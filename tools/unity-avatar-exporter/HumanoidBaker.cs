#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Text;
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    // =====================================================================
    // humanoid 肌肉曲线 → 骨骼局部旋转
    // =====================================================================

    public sealed class HumanoidBaker : IDisposable
    {
        internal sealed class ClipMuscles
        {
            public readonly Dictionary<int, AnimationCurve> muscles = new Dictionary<int, AnimationCurve>();
            public readonly Dictionary<string, AnimationCurve> rootT = new Dictionary<string, AnimationCurve>();
            public readonly Dictionary<string, AnimationCurve> rootQ = new Dictionary<string, AnimationCurve>();
            public readonly HashSet<string> ikTargets = new HashSet<string>();

            public bool Any => muscles.Count > 0 || rootT.Count > 0 || rootQ.Count > 0;
        }

        readonly HumanPoseHandler handler;
        readonly List<Transform> bones = new List<Transform>();
        readonly Dictionary<Transform, Quaternion> rest = new Dictionary<Transform, Quaternion>();
        readonly Transform hips;
        readonly Vector3 restHips;
        HumanPose neutral;

        // 仅从导出实例读取一次身体中心与朝向。中性姿势不与逐帧采样共享肌肉数组。
        public HumanoidBaker(Animator animator)
        {
            handler = new HumanPoseHandler(animator.avatar, animator.transform);
            try
            {
                neutral = new HumanPose { muscles = new float[HumanTrait.MuscleCount] };
                handler.GetHumanPose(ref neutral);
                Array.Clear(neutral.muscles, 0, neutral.muscles.Length);
                handler.SetHumanPose(ref neutral);
                foreach (HumanBodyBones bone in Enum.GetValues(typeof(HumanBodyBones)))
                {
                    if (bone == HumanBodyBones.LastBone) continue;
                    var t = animator.GetBoneTransform(bone);
                    if (t == null || rest.ContainsKey(t)) continue;
                    bones.Add(t);
                    rest.Add(t, t.localRotation);
                }
                hips = animator.GetBoneTransform(HumanBodyBones.Hips);
                restHips = hips != null ? hips.localPosition : Vector3.zero;
            }
            catch
            {
                handler.Dispose();
                throw;
            }
        }

        public void Dispose() => handler.Dispose();

        // clip 里写的肌肉名是 "RightHand.Thumb.1 Stretched"，HumanTrait 里是 "Right Thumb 1 Stretched"，
        // 两套命名都要能吃，统一归一化后建索引。
        static Dictionary<string, int> muscleIndex;

        static void EnsureIndex()
        {
            if (muscleIndex != null) return;
            muscleIndex = new Dictionary<string, int>();
            for (var i = 0; i < HumanTrait.MuscleCount; i++)
                muscleIndex[Normalize(HumanTrait.MuscleName[i])] = i;
        }

        static string Normalize(string name)
        {
            if (string.IsNullOrEmpty(name)) return string.Empty;
            var s = name.Replace("LeftHand.", "Left ").Replace("RightHand.", "Right ");
            var sb = new StringBuilder(s.Length);
            foreach (var c in s.ToLowerInvariant())
                if (char.IsLetterOrDigit(c)) sb.Append(c);
            return sb.ToString();
        }

        static bool IsIkTarget(string name)
        {
            if (name.Length < 7) return false;
            var side = name.StartsWith("Left", StringComparison.Ordinal) ||
                       name.StartsWith("Right", StringComparison.Ordinal);
            if (!side) return false;
            var rest = name.Substring(5);
            return rest.StartsWith("FootT.", StringComparison.Ordinal) ||
                   rest.StartsWith("FootQ.", StringComparison.Ordinal) ||
                   rest.StartsWith("HandT.", StringComparison.Ordinal) ||
                   rest.StartsWith("HandQ.", StringComparison.Ordinal);
        }

        internal static void Collect(ClipMuscles entry, string muscleName, AnimationCurve curve,
            ExportContext ctx)
        {
            if (muscleName.StartsWith("RootT.", StringComparison.Ordinal))
            {
                entry.rootT[muscleName.Substring(6)] = curve;
                return;
            }

            if (muscleName.StartsWith("RootQ.", StringComparison.Ordinal))
            {
                entry.rootQ[muscleName.Substring(6)] = curve;
                return;
            }

            // 手脚 IK 目标，浏览器端不跑 IK，单独计数
            if (IsIkTarget(muscleName))
            {
                entry.ikTargets.Add(muscleName);
                return;
            }

            EnsureIndex();
            if (!muscleIndex.TryGetValue(Normalize(muscleName), out var index))
            {
                ctx.unsupportedCurves++;
                if (!ctx.unsupportedProps.ContainsKey(muscleName)) ctx.unsupportedProps[muscleName] = 0;
                ctx.unsupportedProps[muscleName]++;
                return;
            }

            entry.muscles[index] = curve;
        }

        internal void Flush(ExportContext ctx, ClipMuscles entry, List<CurveRec> into)
        {
            if (!entry.Any) return;
            handler.SetHumanPose(ref neutral);
            try
            {
                Sample(ctx, entry, into);
            }
            finally
            {
                handler.SetHumanPose(ref neutral);
            }
        }

        void Sample(ExportContext ctx, ClipMuscles entry, List<CurveRec> into)
        {
            var times = new List<float>();
            foreach (var c in entry.muscles.Values) foreach (var k in c.keys) times.Add(k.time);
            foreach (var c in entry.rootT.Values) foreach (var k in c.keys) times.Add(k.time);
            foreach (var c in entry.rootQ.Values) foreach (var k in c.keys) times.Add(k.time);
            times.Sort();

            var sampled = new List<float>();
            foreach (var t in times)
                if (sampled.Count == 0 || t - sampled[sampled.Count - 1] > 1e-4f)
                    sampled.Add(t);
            if (sampled.Count == 0) return;

            ctx.humanoidClipCount++;

            // 显式写零仍然是一条有效曲线，否则手势从握拳切回中立时可能保留上一帧。
            var keyed = new HashSet<Transform>();
            foreach (var muscle in entry.muscles.Keys)
            {
                var bone = HumanTrait.BoneFromMuscle(muscle);
                if (bone >= 0 && bone < (int)HumanBodyBones.LastBone)
                    keyed.Add(ctx.animator.GetBoneTransform((HumanBodyBones)bone));
            }
            if (entry.rootQ.Count > 0) keyed.Add(hips);

            var rotations = new Dictionary<Transform, List<Quaternion>>();
            var hipsPositions = new List<Vector3>();
            foreach (var bone in bones) rotations[bone] = new List<Quaternion>();

            var pose = new HumanPose { muscles = new float[HumanTrait.MuscleCount] };
            var p = neutral.bodyPosition;
            var q = neutral.bodyRotation;
            foreach (var t in sampled)
            {
                for (var i = 0; i < pose.muscles.Length; i++) pose.muscles[i] = 0f;
                foreach (var kv in entry.muscles) pose.muscles[kv.Key] = kv.Value.Evaluate(t);

                // 不完整的 RootT / RootQ 按分量回退，不把缺失的轴填成 0。
                pose.bodyPosition = new Vector3(Eval(entry.rootT, "x", t, p.x),
                    Eval(entry.rootT, "y", t, p.y), Eval(entry.rootT, "z", t, p.z));
                var rotation = new Quaternion(Eval(entry.rootQ, "x", t, q.x),
                    Eval(entry.rootQ, "y", t, q.y), Eval(entry.rootQ, "z", t, q.z),
                    Eval(entry.rootQ, "w", t, q.w));
                pose.bodyRotation = Quaternion.Dot(rotation, rotation) > 1e-12f ? rotation.normalized : q;
                handler.SetHumanPose(ref pose);

                foreach (var bone in bones) rotations[bone].Add(bone.localRotation);
                if (hips != null) hipsPositions.Add(hips.localPosition);
            }

            foreach (var kv in rotations)
            {
                if (kv.Value.Count == 0) continue;

                var moved = keyed.Contains(kv.Key) || Quaternion.Angle(rest[kv.Key], kv.Value[0]) > 0.01f;
                for (var i = 1; i < kv.Value.Count && !moved; i++)
                    if (Quaternion.Angle(kv.Value[0], kv.Value[i]) > 0.01f) moved = true;
                if (!moved) continue;

                var values = new float[sampled.Count * 4];
                for (var i = 0; i < sampled.Count; i++)
                {
                    var boneRotation = kv.Value[i];
                    values[i * 4] = boneRotation.x;
                    values[i * 4 + 1] = boneRotation.y;
                    values[i * 4 + 2] = boneRotation.z;
                    values[i * 4 + 3] = boneRotation.w;
                }

                var path = AnimationUtility.CalculateTransformPath(kv.Key, ctx.root);
                into.Add(CurveRec.Raw(path, "rot", null, "linear", sampled.ToArray(), values, 4));
            }

            if (hips != null && hipsPositions.Count > 0)
            {
                var moved = entry.rootT.Count > 0 || Vector3.Distance(restHips, hipsPositions[0]) > 1e-4f;
                for (var i = 1; i < hipsPositions.Count && !moved; i++)
                    if (Vector3.Distance(hipsPositions[0], hipsPositions[i]) > 1e-4f) moved = true;

                if (moved)
                {
                    var values = new float[sampled.Count * 3];
                    for (var i = 0; i < sampled.Count; i++)
                    {
                        values[i * 3] = hipsPositions[i].x;
                        values[i * 3 + 1] = hipsPositions[i].y;
                        values[i * 3 + 2] = hipsPositions[i].z;
                    }

                    var path = AnimationUtility.CalculateTransformPath(hips, ctx.root);
                    into.Add(CurveRec.Raw(path, "pos", null, "linear", sampled.ToArray(), values, 3));
                }
            }
        }

        static float Eval(Dictionary<string, AnimationCurve> curves, string key, float t, float fallback) =>
            curves.TryGetValue(key, out var c) ? c.Evaluate(t) : fallback;
    }
}
#endif

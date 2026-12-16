#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    // =====================================================================
    // 导出上下文：clip 注册、曲线烘焙、humanoid 采样
    // =====================================================================

    public sealed class ExportContext
    {
        public Transform root;
        public Animator animator;
        public HumanoidBaker humanoid;
        public readonly Dictionary<string, AnimationClip> clips = new Dictionary<string, AnimationClip>();
        public readonly Dictionary<string, List<CurveRec>> bakedCurves =
            new Dictionary<string, List<CurveRec>>();
        public readonly Dictionary<string, bool> activeDefaults = new Dictionary<string, bool>();
        public readonly HashSet<string> activePaths = new HashSet<string>();
        public readonly HashSet<string> unknownConditionModes = new HashSet<string>();
        public readonly Dictionary<string, int> unsupportedProps = new Dictionary<string, int>();

        public int layerCount;
        public int stateCount;
        public int transitionCount;
        public int curveCount;
        public int unsupportedCurves;
        public int ignoredBehaviours;
        public int humanoidClipCount;
        public int mirroredStates;
        public int layerControlCount;
        public int playableControlCount;
        public int constraintCount;
        public int constraintSources;
        public int unsupportedConstraints;

        readonly Dictionary<AnimationClip, string> clipKeys = new Dictionary<AnimationClip, string>();

        public static void ctxCount(Dictionary<string, int> map, string key)
        {
            if (string.IsNullOrEmpty(key)) key = "(empty)";
            map.TryGetValue(key, out var n);
            map[key] = n + 1;
        }

        public string RegisterClip(AnimationClip clip)
        {
            if (clip == null) return null;
            if (clipKeys.TryGetValue(clip, out var existing)) return existing;

            var baseKey = "c_" + clip.name;
            var key = baseKey;
            var n = 2;
            while (clips.ContainsKey(key)) key = baseKey + "#" + n++;

            clipKeys[clip] = key;
            clips[key] = clip;
            return key;
        }

        public void Bake(AnimationClip clip, string key)
        {
            var list = new List<CurveRec>();
            var groups = new Dictionary<string, CurveGroup>();
            var muscles = new HumanoidBaker.ClipMuscles();

            foreach (var binding in AnimationUtility.GetCurveBindings(clip))
            {
                var curve = AnimationUtility.GetEditorCurve(clip, binding);
                if (curve == null || curve.length == 0) continue;

                // humanoid 肌肉曲线（classID 95）：整体走 HumanPoseHandler 采样
                if (binding.type == typeof(Animator))
                {
                    HumanoidBaker.Collect(muscles, binding.propertyName, curve, this);
                    continue;
                }

                var prop = binding.propertyName;
                if (prop == "m_IsActive")
                {
                    activePaths.Add(binding.path);
                    list.Add(CurveRec.Scalar(binding.path, "active", curve, true));
                    continue;
                }

                if (prop.StartsWith("blendShape.", StringComparison.Ordinal))
                {
                    list.Add(CurveRec.Scalar(binding.path, "morph", curve, false,
                        prop.Substring("blendShape.".Length), 0.01f));
                    continue;
                }

                if (prop.StartsWith("material.", StringComparison.Ordinal) ||
                    prop.StartsWith("materials.", StringComparison.Ordinal))
                {
                    MaterialChannel(binding.path, prop, curve, groups);
                    continue;
                }

                if (!TransformChannel(binding.path, prop, curve, groups))
                {
                    unsupportedCurves++;
                    ctxCount(unsupportedProps, prop);
                }
            }

            foreach (var group in groups.Values)
            {
                var rec = group.Build();
                if (rec != null) list.Add(rec);
            }

            humanoid.Flush(this, muscles, list);

            curveCount += list.Count;
            bakedCurves[key] = list;
        }

        static void MaterialChannel(string path, string prop, AnimationCurve curve,
            Dictionary<string, CurveGroup> groups)
        {
            var body = prop;
            var prefixEnd = body.IndexOf('.');
            if (prefixEnd < 0) return;
            body = body.Substring(prefixEnd + 1);

            var dot = body.LastIndexOf('.');
            var component = string.Empty;
            if (dot > 0 && body.Length - dot == 2)
            {
                component = body.Substring(dot + 1);
                body = body.Substring(0, dot);
            }

            var key = "mat|" + path + "|" + body;
            if (!groups.TryGetValue(key, out var group))
                groups[key] = group = new CurveGroup(path, "mat", body);
            group.Add(component, curve);
        }

        static bool TransformChannel(string path, string prop, AnimationCurve curve,
            Dictionary<string, CurveGroup> groups)
        {
            string channel;
            string component;

            if (prop.StartsWith("m_LocalPosition.", StringComparison.Ordinal))
            {
                channel = "pos";
                component = prop.Substring("m_LocalPosition.".Length);
            }
            else if (prop.StartsWith("m_LocalRotation.", StringComparison.Ordinal))
            {
                channel = "rot";
                component = prop.Substring("m_LocalRotation.".Length);
            }
            else if (prop.StartsWith("m_LocalScale.", StringComparison.Ordinal))
            {
                channel = "scale";
                component = prop.Substring("m_LocalScale.".Length);
            }
            else if (prop.IndexOf("EulerAngles", StringComparison.Ordinal) >= 0)
            {
                channel = "euler";
                component = prop.Substring(prop.LastIndexOf('.') + 1);
            }
            else
            {
                return false;
            }

            var key = channel + "|" + path;
            if (!groups.TryGetValue(key, out var group))
                groups[key] = group = new CurveGroup(path, channel, null);
            group.Add(component, curve);
            return true;
        }
    }

    // ---------- 收尾：active 默认值 ----------

    public static class EdgeCases
    {
        public static void Resolve(GameObject instance, ExportContext ctx)
        {
            foreach (var path in ctx.activePaths)
            {
                var t = string.IsNullOrEmpty(path) ? instance.transform : instance.transform.Find(path);
                if (t == null) continue;
                ctx.activeDefaults[path] = t.gameObject.activeSelf;
            }
        }
    }
}
#endif

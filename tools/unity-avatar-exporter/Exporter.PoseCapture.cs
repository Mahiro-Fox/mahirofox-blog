#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        const string CaptureMenu = "Tools/Avatar Runtime/Capture Controller Poses";
        const int CaptureFps = 60;
        const string VerifyMenu = "Tools/Avatar Runtime/Verify Humanoid Bake Order";

        [MenuItem(VerifyMenu, true)]
        static bool CanVerify() => CanCapture();

        [MenuItem(VerifyMenu)]
        static void VerifySelected()
        {
            var profile = (AvatarExporterProfile)Selection.activeObject;
            var error = RunExport(profile.ToRequest(), true);
            if (error != null) Debug.LogError("[AvatarRuntime] " + error);
        }

        // 使用同一份导出实例和固定参考姿势，按 clip 键比较最终序列化的曲线，不写磁盘。
        static string VerifyReverseBake(ExportContext ctx)
        {
            if (ctx.humanoidClipCount == 0) return "没有可验证的人形动画";
            var count = ctx.humanoidClipCount;
            var keys = ctx.clips.Keys.ToList();
            var changed = new List<string>();
            string Curves(string key)
            {
                var w = new JsonWriter(4096).BeginArray();
                foreach (var curve in ctx.bakedCurves[key]) curve.Write(w);
                return w.EndArray().ToString();
            }
            keys.Reverse();
            foreach (var key in keys)
            {
                var forward = Curves(key);
                ctx.Bake(ctx.clips[key], key);
                if (forward != Curves(key)) changed.Add(key);
            }
            if (changed.Count != 0) return "烘焙顺序影响以下片段 " + string.Join(", ", changed);
            Debug.Log($"[AvatarRuntime] 正逆序曲线一致，片段 {keys.Count}，其中人形 {count}");
            return null;
        }

        [MenuItem(CaptureMenu, true)]
        static bool CanCapture() =>
            !EditorApplication.isPlayingOrWillChangePlaymode &&
            Selection.activeObject is AvatarExporterProfile profile && profile.prefab != null;

        [MenuItem(CaptureMenu)]
        static void CaptureSelected()
        {
            var profile = (AvatarExporterProfile)Selection.activeObject;
            var name = Path.GetFileNameWithoutExtension(profile.PrefabPath);
            var path = EditorUtility.SaveFilePanel("保存控制器姿势基准", "", name + ".poses", "json");
            if (string.IsNullOrEmpty(path)) return;
            File.WriteAllText(path, CaptureControllerPoses(profile));
            Debug.Log($"[AvatarRuntime] 已保存姿势基准 {path}");
        }

        // 供菜单和 Unity MCP 共用。每个控制器独立加载，不写入原 prefab 或当前场景。
        public static string CaptureControllerPoses(AvatarExporterProfile profile)
        {
            if (EditorApplication.isPlayingOrWillChangePlaymode)
                throw new InvalidOperationException("请在编辑模式采集控制器姿势");
            var path = profile.PrefabPath;
            var descriptor = FindDescriptor(profile.prefab);
            if (descriptor == null) throw new InvalidOperationException("缺少 VRCAvatarDescriptor");
            var layers = ReadPlayableLayers(descriptor)
                .Where(layer => layer.id == "base" || layer.id == "gesture").ToList();
            if (layers.Count == 0) throw new InvalidOperationException("没有自定义 Base 或 Gesture 控制器");

            var w = new JsonWriter().BeginObject()
                .Key("version").Value(1).Key("stage").Value("controller")
                .Key("avatar").Value(Path.GetFileNameWithoutExtension(path))
                .Key("unity").Value(Application.unityVersion)
                .Key("fps").Value(CaptureFps).Key("runs").BeginArray();
            foreach (var layer in layers)
            {
                var root = PrefabUtility.LoadPrefabContents(path);
                try
                {
                    var animator = root.GetComponent<Animator>();
                    if (animator == null || animator.avatar == null || !animator.avatar.isHuman)
                        throw new InvalidOperationException("需要人形 Animator");
                    animator.enabled = true;
                    if (!root.activeSelf) root.SetActive(true);
                    animator.runtimeAnimatorController = layer.runtimeController;
                    animator.cullingMode = AnimatorCullingMode.AlwaysAnimate;
                    animator.fireEvents = false;
                    animator.applyRootMotion = false;
                    animator.speed = 1f;
                    animator.Rebind();
                    CaptureRun(w, animator, layer.id);
                }
                finally
                {
                    PrefabUtility.UnloadPrefabContents(root);
                }
            }
            return w.EndArray().EndObject().ToString();
        }

        static void CaptureRun(JsonWriter w, Animator animator, string playable)
        {
            var bones = new List<KeyValuePair<string, Transform>>();
            var paths = new HashSet<string>();
            foreach (HumanBodyBones bone in Enum.GetValues(typeof(HumanBodyBones)))
            {
                if (bone == HumanBodyBones.LastBone) continue;
                var t = animator.GetBoneTransform(bone);
                if (t == null) continue;
                var path = AnimationUtility.CalculateTransformPath(t, animator.transform);
                if (path.Length == 0) continue;
                if (!paths.Add(path)) throw new InvalidOperationException("人形骨骼路径重复 " + path);
                bones.Add(new KeyValuePair<string, Transform>(path, t));
            }

            if (bones.Count == 0) throw new InvalidOperationException("没有可采集的人形骨骼");
            var parameters = animator.parameters.ToDictionary(p => p.name);
            w.BeginObject().Key("playable").Value(playable).Key("defaults").BeginObject();
            // 不同控制器可能为同名参数设置不同的初值。
            foreach (var p in parameters.Values)
            {
                if (p.type == AnimatorControllerParameterType.Bool) w.Key(p.name).Value(p.defaultBool ? 1 : 0);
                if (p.type == AnimatorControllerParameterType.Float) w.Key(p.name).Value(p.defaultFloat);
                if (p.type == AnimatorControllerParameterType.Int) w.Key(p.name).Value(p.defaultInt);
            }
            w.EndObject().Key("samples").BeginArray();
            // 参数写入发生在对应区间第一帧之前；记录实际存在的输入，供 TS 原样回放。
            void Sample(string label, int frames, params (string name, float value)[] inputs)
            {
                w.BeginObject().Key("label").Value(label).Key("frames").Value(frames)
                    .Key("inputs").BeginObject();
                foreach (var input in inputs)
                {
                    if (!parameters.TryGetValue(input.name, out var p)) continue;
                    switch (p.type)
                    {
                        case AnimatorControllerParameterType.Bool: animator.SetBool(p.nameHash, input.value != 0); break;
                        case AnimatorControllerParameterType.Int: animator.SetInteger(p.nameHash, (int)input.value); break;
                        case AnimatorControllerParameterType.Float: animator.SetFloat(p.nameHash, input.value); break;
                        default: continue;
                    }
                    w.Key(input.name).Value(input.value);
                }
                w.EndObject();
                for (var i = 0; i < frames; i++) animator.Update(1f / CaptureFps);
                if (!animator.isInitialized || animator.layerCount == 0)
                    throw new InvalidOperationException("控制器未初始化 " + playable);

                w.Key("layers").BeginArray();
                for (var i = 0; i < animator.layerCount; i++)
                {
                    var state = animator.GetCurrentAnimatorStateInfo(i);
                    w.BeginObject().Key("name").Value(animator.GetLayerName(i))
                        .Key("stateHash").Value(state.fullPathHash)
                        .Key("normalized").Value(state.normalizedTime)
                        .Key("transition").Value(animator.IsInTransition(i))
                        .Key("clips").BeginArray();
                    foreach (var info in animator.GetCurrentAnimatorClipInfo(i))
                        w.Value(info.clip.name);
                    w.EndArray().EndObject();
                }
                w.EndArray().Key("bones").BeginObject();
                foreach (var bone in bones)
                {
                    var p = VrmAxis.Position(bone.Value.localPosition);
                    var q = VrmAxis.Rotation(bone.Value.localRotation);
                    w.Key(bone.Key).BeginArray().Value(p.x).Value(p.y).Value(p.z)
                        .Value(q.x).Value(q.y).Value(q.z).Value(q.w).EndArray();
                }
                w.EndObject().EndObject();
            }

            Sample("idle", 120, ("IsLocal", 1), ("Grounded", 1), ("Upright", 1),
                ("VelocityX", 0), ("VelocityZ", 0), ("GestureLeft", 0), ("GestureRight", 0));
            if (playable == "base")
            {
                Sample("walk", 60, ("VelocityZ", 1.56f));
                Sample("run", 60, ("VelocityZ", 3.4f));
                Sample("restore", 120, ("VelocityZ", 0));
            }
            else
            {
                foreach (var side in new[] { "GestureLeft", "GestureRight" })
                {
                    if (!parameters.ContainsKey(side)) continue;
                    for (var gesture = 1; gesture <= 7; gesture++)
                        Sample(side + gesture, 30, (side, gesture), (side + "Weight", 1));
                    Sample(side + "Restore", 60, (side, 0), (side + "Weight", 0));
                }
            }
            w.EndArray().EndObject();
        }
    }
}
#endif

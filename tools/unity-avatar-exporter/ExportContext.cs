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
        public Dictionary<AnimationClip, AnimationClip> clipOverrides;
        public readonly HashSet<string> floatParameters = new HashSet<string>(StringComparer.Ordinal);
        public int parameterCurveCount;
        public int directTreeCount;
        public readonly Dictionary<string, AnimationClip> clips = new Dictionary<string, AnimationClip>();
        public readonly Dictionary<string, List<CurveRec>> bakedCurves =
            new Dictionary<string, List<CurveRec>>();
        public readonly Dictionary<string, bool> activeDefaults = new Dictionary<string, bool>();
        public readonly Dictionary<string, bool> rendererDefaults = new Dictionary<string, bool>();
        public readonly Dictionary<string, int[]> materialSlots = new Dictionary<string, int[]>();
        public readonly List<Material> materials = new List<Material>();
        readonly Dictionary<Material, int> materialIds = new Dictionary<Material, int>();
        public int materialCurveCount;

        // 保留不同资源的身份，空引用单独表示，不能与缺失资源混淆。
        public int MaterialId(Material material)
        {
            if (material == null) return -1;
            if (materialIds.TryGetValue(material, out var id)) return id;
            id = materials.Count;
            materials.Add(material);
            materialIds.Add(material, id);
            return id;
        }

        bool ReadMaterialCurve(AnimationClip clip, EditorCurveBinding binding, List<CurveRec> into)
        {
            const string prefix = "m_Materials.Array.data[";
            var prop = binding.propertyName;
            if ((binding.type != typeof(Renderer) && binding.type != typeof(MeshRenderer) &&
                 binding.type != typeof(SkinnedMeshRenderer)) ||
                !prop.StartsWith(prefix, StringComparison.Ordinal) || !prop.EndsWith("]", StringComparison.Ordinal) ||
                !int.TryParse(prop.Substring(prefix.Length, prop.Length - prefix.Length - 1), out var slot) || slot < 0)
                return false;
            var keys = AnimationUtility.GetObjectReferenceCurve(clip, binding);
            if (keys == null || keys.Length == 0) return false;
            var times = new float[keys.Length];
            var values = new float[keys.Length];
            for (var i = 0; i < keys.Length; i++)
            {
                var value = keys[i].value;
                if (value != null && !(value is Material)) return false;
                times[i] = keys[i].time;
                values[i] = MaterialId(value as Material);
            }
            into.Add(CurveRec.Raw(binding.path, "materialSlot", slot.ToString(), "step", times, values, 1));
            materialCurveCount++;
            return true;
        }
        public readonly HashSet<string> activePaths = new HashSet<string>();
        public readonly HashSet<string> unknownConditionModes = new HashSet<string>();
        public readonly Dictionary<string, int> unsupportedProps = new Dictionary<string, int>();
        public readonly Dictionary<string, List<EditorCurveBinding>> skipped = new Dictionary<string, List<EditorCurveBinding>>();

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
        internal readonly List<(string path, string role)> constraintPaths = new List<(string, string)>();
        internal readonly List<(string path, string reason)> constraintIssues = new List<(string, string)>();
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
            if (clipOverrides != null && clipOverrides.TryGetValue(clip, out var replacement))
                clip = replacement;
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
            void Skip(EditorCurveBinding binding)
            {
                if (!skipped.TryGetValue(key, out var items))
                    skipped[key] = items = new List<EditorCurveBinding>();
                items.Add(binding);
                unsupportedCurves++;
                ctxCount(unsupportedProps, binding.propertyName);
            }
            var list = new List<CurveRec>();
            foreach (var binding in AnimationUtility.GetObjectReferenceCurveBindings(clip))
                if (!ReadMaterialCurve(clip, binding, list)) Skip(binding);
            var groups = new Dictionary<string, CurveGroup>();
            var muscles = new HumanoidBaker.ClipMuscles();

            foreach (var binding in AnimationUtility.GetCurveBindings(clip))
            {
                var curve = AnimationUtility.GetEditorCurve(clip, binding);
                if (curve == null || curve.length == 0) continue;

                // Animator 同时承载根节点浮点参数和人形肌肉。MA 的中继参数会影响后续状态转移。
                if (binding.type == typeof(Animator))
                {
                    if (string.IsNullOrEmpty(binding.path) && floatParameters.Contains(binding.propertyName))
                    {
                        list.Add(CurveRec.Scalar("", "param", curve, false, binding.propertyName));
                        parameterCurveCount++;
                        continue;
                    }
                    if (!HumanoidBaker.Collect(muscles, binding.propertyName, curve)) Skip(binding);
                    continue;
                }

                var prop = binding.propertyName;
                if (prop == "m_IsActive" && binding.type == typeof(GameObject))
                {
                    activePaths.Add(binding.path);
                    list.Add(CurveRec.Scalar(binding.path, "active", curve, true));
                    continue;
                }

                // 只处理网格渲染器，避免把约束、脚本等组件的开关误作配件显隐。
                if (prop == "m_Enabled" &&
                    (binding.type == typeof(Renderer) || binding.type == typeof(MeshRenderer) ||
                     binding.type == typeof(SkinnedMeshRenderer)))
                {
                    list.Add(CurveRec.Scalar(binding.path, "renderer", curve, true));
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

                // MA Shape Changer 的预处理占位轨道不对应实际节点。
                if (binding.type == typeof(Transform) && binding.path == "__MA/ShapeChanger/PrepassPlaceholder" &&
                    root.Find(binding.path) == null) continue;

                if (!TransformChannel(binding.path, prop, curve, groups))
                {
                    Skip(binding);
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
            // 包含静态关闭的父对象。用 activeSelf，避免父对象重新打开后子件仍然隐藏。
            foreach (var renderer in instance.GetComponentsInChildren<Renderer>(true))
            {
                if (!(renderer is MeshRenderer) && !(renderer is SkinnedMeshRenderer)) continue;
                var path = AnimationUtility.CalculateTransformPath(renderer.transform, instance.transform);
                ctx.rendererDefaults[path] = renderer.enabled;
                ctx.materialSlots[path] = Array.ConvertAll(renderer.sharedMaterials, ctx.MaterialId);
                for (var node = renderer.transform; node != instance.transform; node = node.parent)
                    if (!node.gameObject.activeSelf)
                        ctx.activePaths.Add(AnimationUtility.CalculateTransformPath(node, instance.transform));
            }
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

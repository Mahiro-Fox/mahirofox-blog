#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        static PlayableLayer ResolveController(RuntimeAnimatorController runtime, int typeCode)
        {
            var source = runtime;
            Dictionary<AnimationClip, AnimationClip> overrides = null;
            if (runtime is AnimatorOverrideController wrapper)
            {
                source = wrapper.runtimeAnimatorController;
                var pairs = new List<KeyValuePair<AnimationClip, AnimationClip>>(wrapper.overridesCount);
                wrapper.GetOverrides(pairs);
                overrides = pairs.Where(p => p.Key != null && p.Value != null)
                    .ToDictionary(p => p.Key, p => p.Value);
            }
            if (!(source is AnimatorController ctrl))
                throw new InvalidOperationException($"无法解析播放层 {LayerId(typeCode)} 的控制器 {runtime.name}");
            return new PlayableLayer
            {
                id = LayerId(typeCode), typeCode = typeCode, runtimeController = runtime,
                controller = ctrl, overrides = overrides
            };
        }

        // MA 通常在构建头像时才合并控制器。直接读取预制体时需要收集嵌套预制体上的组件。
        static void AddMergedControllers(GameObject root, List<PlayableLayer> sources)
        {
            foreach (var component in root.GetComponentsInChildren<MonoBehaviour>(true))
            {
                if (component == null || !component.enabled ||
                    component.GetType().Name != "ModularAvatarMergeAnimator") continue;
                var so = new SerializedObject(component);
                var runtime = so.FindProperty("animator")?.objectReferenceValue as RuntimeAnimatorController;
                if (runtime == null) continue;
                // 相对路径还需要重写曲线和遮罩，不能把子物体路径当作头像根路径。
                if (so.FindProperty("pathMode")?.intValue != 1 ||
                    (so.FindProperty("mergeAnimatorMode")?.intValue ?? 0) != 0)
                {
                    Debug.LogWarning($"[AvatarRuntime] 跳过 {runtime.name}：目前仅支持 MA 绝对路径追加模式");
                    continue;
                }
                var source = ResolveController(runtime, so.FindProperty("layerType")?.intValue ?? 5);
                source.isMerge = true;
                source.priority = so.FindProperty("layerPriority")?.intValue ?? 0;
                source.matchDefaults = so.FindProperty("matchAvatarWriteDefaults")?.boolValue ?? false;
                sources.Add(source);
                Debug.Log($"[AvatarRuntime] MA 合并 {runtime.name} → {source.id}，优先级 {source.priority}");
            }
        }

        static Dictionary<string, GraphData> ReadMergedGraphs(List<PlayableLayer> sources, ExportContext ctx)
        {
            // 每个控制器独立解析替换表，避免主控制器的空片段覆盖 MA 引用的原动画。
            foreach (var source in sources)
            {
                ctx.clipOverrides = source.overrides;
                source.graph = GraphReader.Read(source.controller, ctx);
            }
            ctx.clipOverrides = null;

            var graphs = new Dictionary<string, GraphData>(StringComparer.OrdinalIgnoreCase);
            foreach (var group in sources.GroupBy(s => s.id))
            {
                var graph = new GraphData();
                graphs.Add(group.Key, graph);
                var defaults = group.Where(s => !s.isMerge).SelectMany(s => s.graph.layers)
                    .Where(l => !l.additive).SelectMany(l => l.states)
                    .Select(s => s.writeDefaults).Distinct().ToArray();
                // 同优先级保持组件顺序，原控制器优先级为零。
                var exportedCount = 0;
                foreach (var source in group.OrderBy(s => s.priority))
                {
                    source.exportedIndices = new int[source.graph.layers.Count];
                    foreach (var layer in source.graph.layers)
                    {
                        layer.controllerName = source.runtimeController.name;
                        source.exportedIndices[layer.index] = layer.states.Count == 0 ? -1 : exportedCount++;
                        if (layer.index == 0) layer.defaultWeight = 1f;
                        if (source.matchDefaults && defaults.Length == 1 && !layer.additive)
                            foreach (var state in layer.states) state.writeDefaults = defaults[0];
                        layer.index = graph.layers.Count;
                        graph.layers.Add(layer);
                    }
                }
            }

            // 行为使用源控制器的局部索引。跨播放层控制指向目标主控制器；
            // 写出时空层会被省略，运行时按实际数组位置寻址。
            foreach (var source in sources)
            foreach (var layer in source.graph.layers)
            foreach (var state in layer.states)
            foreach (var control in state.behaviours)
            {
                if (control.kind != "setLayerWeight") continue;
                var target = string.Equals(source.id, control.playable, StringComparison.OrdinalIgnoreCase)
                    ? source
                    : sources.FirstOrDefault(s => string.Equals(s.id, control.playable, StringComparison.OrdinalIgnoreCase));
                var local = control.layerIndex;
                control.layerIndex = target != null && local >= 0 && local < target.exportedIndices.Length
                    ? target.exportedIndices[local] : -1;
                if (control.layerIndex < 0)
                    Debug.LogWarning($"[AvatarRuntime] {source.id}/{state.id} 的权重目标 {control.playable}[{local}] 为空或不存在");
            }
            return graphs;
        }
    }
}
#endif

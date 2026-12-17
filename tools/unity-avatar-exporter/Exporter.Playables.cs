#if UNITY_EDITOR
using UnityEditor;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static partial class Exporter
    {
        // ---------- 写播放层 ----------

        static void WritePlayable(JsonWriter w, PlayableLayer layer, GraphData graph, ExportContext ctx)
        {
            w.BeginObject()
                .Key("id").Value(layer.id)
                .Key("name").Value(layer.runtimeController.name)
                .Key("weight").Value(1f)
                .Key("blend").Value(IsAdditive(layer.typeCode) ? "additive" : "override")
                .Key("layers").BeginArray();

            // 没有 state 的层（空 state machine）在运行时等价于不参与混合，直接不导出，
            // 否则 entry 只能是空串，前端会报成「悬空引用」。
            foreach (var l in graph.layers)
                if (l.states.Count > 0) WriteLayer(w, l, ctx);

            w.EndArray().EndObject();
        }

        static void WriteLayer(JsonWriter w, LayerGraph layer, ExportContext ctx)
        {
            ctx.layerCount++;

            w.BeginObject()
                .Key("index").Value(layer.index)
                .Key("controller").Value(layer.controllerName)
                .Key("name").Value(layer.name)
                // 索引 0 是 Unity 的基础层：Inspector 里权重不可编辑、运行时恒为 1，
                // 控制器资产里保存的 defaultWeight=0 只是这个不可编辑字段的占位值。
                // VRChat 的 Base / Action 控制器都是这么存的，照抄会让整层一帧都不动。
                .Key("weight").Value(layer.index == 0 ? 1f : layer.defaultWeight)
                // 混合模式是**层级**属性：khr_Additive 的 Base Layer 是 Override、
                // 只有 Idle 层是 Additive，按播放层整体判定会把空层也算成 additive。
                .Key("blend").Value(layer.additive ? "additive" : "override");

            if (layer.mask == null)
            {
                w.Key("mask").Null();
            }
            else
            {
                w.Key("mask").BeginObject().Key("humanoid").BeginArray();
                foreach (var part in layer.mask.humanoidParts) w.Value(part);
                w.EndArray().Key("bones").BeginArray();
                // humanoid 部分在 Unity 里是「按肌肉组」开关，前端拿不到组→骨骼的映射，
                // 所以在这里展开成具体骨骼路径，运行时只做路径匹配，不做语义猜测。
                foreach (var path in layer.mask.bonePaths) w.Value(path);
                w.EndArray().Key("paths").BeginArray();
                foreach (var path in layer.mask.transformPaths) w.Value(path);
                w.EndArray().EndObject();
            }

            var entryId = layer.entryId;
            if (string.IsNullOrEmpty(entryId) && layer.states.Count > 0) entryId = layer.states[0].id;
            w.Key("entry").Value(entryId);

            w.Key("states").BeginObject();
            foreach (var state in layer.states)
            {
                ctx.stateCount++;
                if (state.mirror) ctx.mirroredStates++;

                w.Key(state.id).BeginObject()
                    .Key("name").Value(state.name)
                    .Key("machine").Value(state.machine ?? string.Empty)
                    .Key("speed").Value(state.speed)
                    .Key("mirror").Value(state.mirror)
                    .Key("cycleOffset").Value(state.cycleOffset)
                    .Key("writeDefaults").Value(state.writeDefaults);

                if (state.speedParam != null) w.Key("speedParam").Value(state.speedParam);
                if (state.timeParam != null) w.Key("timeParam").Value(state.timeParam);
                if (state.mirrorParam != null) w.Key("mirrorParam").Value(state.mirrorParam);
                if (state.cycleOffsetParam != null) w.Key("cycleOffsetParam").Value(state.cycleOffsetParam);

                w.Key("motion");
                if (state.clipKey != null)
                    w.BeginObject().Key("kind").Value("clip").Key("clip").Value(state.clipKey).EndObject();
                else if (state.tree != null)
                    WriteTree(w, state.tree);
                else
                    w.Null();

                w.Key("behaviours").BeginArray();
                foreach (var b in state.behaviours) WriteBehaviour(w, b, ctx);
                w.EndArray();

                w.Key("transitions").BeginArray();
                foreach (var t in state.transitions)
                {
                    ctx.transitionCount++;
                    WriteTransition(w, t);
                }
                w.EndArray().EndObject();
            }
            w.EndObject();

            w.Key("root").Value(layer.rootMachine ?? string.Empty);
            w.Key("machines").BeginObject();
            foreach (var machine in layer.machines)
            {
                w.Key(machine.id).BeginObject()
                    .Key("name").Value(machine.name);

                if (!string.IsNullOrEmpty(machine.parent)) w.Key("parent").Value(machine.parent);
                if (!string.IsNullOrEmpty(machine.defaultState)) w.Key("default").Value(machine.defaultState);

                w.Key("entries").BeginArray();
                foreach (var t in machine.entries) WriteTransition(w, t);
                w.EndArray();

                w.Key("anyState").BeginArray();
                foreach (var t in machine.anyState) WriteTransition(w, t);
                w.EndArray();

                w.Key("exits").BeginArray();
                foreach (var t in machine.exits) WriteTransition(w, t);
                w.EndArray().EndObject();
            }
            w.EndObject().EndObject();
        }

        static void WriteTransition(JsonWriter w, TransitionRec t)
        {
            w.BeginObject()
                .Key("to").Value(t.to ?? string.Empty)
                .Key("duration").Value(t.duration)
                .Key("hasFixedDuration").Value(t.hasFixedDuration)
                .Key("offset").Value(t.offset)
                .Key("interruptionSource").Value(t.interruptionSource)
                .Key("orderedInterruption").Value(t.orderedInterruption)
                .Key("canTransitionToSelf").Value(t.canTransitionToSelf)
                .Key("hasExitTime").Value(t.hasExitTime)
                .Key("exitTime").Value(t.exitTime);

            if (!string.IsNullOrEmpty(t.toMachine)) w.Key("toMachine").Value(t.toMachine);
            if (t.exit) w.Key("exit").Value(true);

            w.Key("conditions").BeginArray();
            foreach (var c in t.conditions)
            {
                w.BeginObject()
                    .Key("param").Value(c.param)
                    .Key("mode").Value(c.mode)
                    .Key("threshold").Threshold(c.threshold)
                    .EndObject();
            }
            w.EndArray().EndObject();
        }

        static void WriteBehaviour(JsonWriter w, BehaviourRec b, ExportContext ctx)
        {
            switch (b.kind)
            {
                case "setParams":
                    w.BeginObject().Key("kind").Value("setParams")
                        .Key("on").Value("enter")
                        .Key("params").BeginArray();
                    foreach (var p in b.paramsList)
                    {
                        w.BeginObject()
                            .Key("name").Value(p.name)
                            .Key("op").Value(p.op)
                            .Key("value").Value(p.value);
                        if (!string.IsNullOrEmpty(p.source)) w.Key("source").Value(p.source);
                        if (p.op == "random") w.Key("min").Value(p.min).Key("max").Value(p.max);
                        w.EndObject();
                    }
                    w.EndArray().EndObject();
                    break;

                case "setLayerWeight":
                    // 控制器内某一层的权重（VRCAnimatorLayerControl）
                    ctx.layerControlCount++;
                    w.BeginObject().Key("kind").Value("setLayerWeight")
                        .Key("on").Value("enter")
                        .Key("playable").Value(b.playable ?? "FX")
                        .Key("layer").Value(b.layerIndex)
                        .Key("weight").Value(b.weight)
                        .Key("duration").Value(b.duration)
                        .EndObject();
                    break;

                case "setPlayableWeight":
                    // 整个播放层（Base / Additive / Gesture / Action / FX）的权重。
                    // VRCPlayableLayerControl 只能指向 Action/FX/Gesture/Additive 四层。
                    ctx.playableControlCount++;
                    w.BeginObject().Key("kind").Value("setPlayableWeight")
                        .Key("on").Value("enter")
                        .Key("playable").Value(b.playable ?? "Action")
                        .Key("weight").Value(b.weight)
                        .Key("duration").Value(b.duration)
                        .EndObject();
                    break;

                default:
                    ctx.ignoredBehaviours++;
                    w.BeginObject().Key("kind").Value("noop").Key("type").Value(b.typeName).EndObject();
                    break;
            }
        }

        static void WriteTree(JsonWriter w, TreeRec tree)
        {
            w.BeginObject().Key("kind").Value("tree")
                .Key("blendType").Value(tree.blendType)
                .Key("param").Value(tree.param ?? string.Empty);

            if (tree.paramY != null) w.Key("paramY").Value(tree.paramY);
            if (tree.blendType == "Direct")
                w.Key("normalizeBlendValues").Value(tree.normalizeBlendValues);

            w.Key("children").BeginArray();
            foreach (var child in tree.children)
            {
                w.BeginObject()
                    .Key("threshold").Threshold(child.threshold)
                    .Key("pos").BeginArray().Value(child.pos.x).Value(child.pos.y).EndArray()
                    .Key("speed").Value(child.speed)
                    .Key("cycleOffset").Value(child.cycleOffset)
                    .Key("mirror").Value(child.mirror);
                if (child.directBlendParameter != null)
                    w.Key("directBlendParameter").Value(child.directBlendParameter);
                w.Key("motion");

                if (child.clipKey != null)
                    w.BeginObject().Key("kind").Value("clip").Key("clip").Value(child.clipKey).EndObject();
                else if (child.tree != null)
                    WriteTree(w, child.tree);
                else
                    w.Null();

                w.EndObject();
            }
            w.EndArray().EndObject();
        }

        static void WriteClip(JsonWriter w, string key, AnimationClip clip, ExportContext ctx)
        {
            w.Key(key).BeginObject()
                .Key("name").Value(clip.name)
                .Key("duration").Value(clip.length)
                .Key("loop").Value(AnimationUtility.GetAnimationClipSettings(clip).loopTime)
                .Key("curves").BeginArray();

            if (ctx.bakedCurves.TryGetValue(key, out var curves))
                foreach (var curve in curves)
                    curve.Write(w);

            w.EndArray();
            if (ctx.skipped.TryGetValue(key, out var skipped))
            {
                w.Key("unsupported").BeginArray();
                foreach (var binding in skipped)
                    w.BeginObject().Key("path").Value(binding.path)
                        .Key("component").Value(binding.type?.Name ?? "")
                        .Key("property").Value(binding.propertyName)
                        .Key("objectReference").Value(binding.isPPtrCurve).EndObject();
                w.EndArray();
            }
            w.EndObject();
        }
    }
}
#endif

#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using UnityEditor;
using UnityEditor.Animations;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    public static class GraphReader
    {
        /**
         * AvatarMask 的 body part → 骨骼。Unity 的 mask UI 只有这 13 个开关，
         * 且没有公开 API 反查「哪些骨骼属于该 part」，所以按官方 UI 的分组手工映射。
         * 未列出的 part（HandIK / FootIK 里的 IK goal）没有对应骨骼，返回空。
         */
        static HumanBodyBones[] BonesOf(AvatarMaskBodyPart part)
        {
            switch (part)
            {
                case AvatarMaskBodyPart.Root:
                    return new[] { HumanBodyBones.Hips };
                case AvatarMaskBodyPart.Body:
                    return new[]
                    {
                        HumanBodyBones.Spine, HumanBodyBones.Chest,
                        HumanBodyBones.UpperChest, HumanBodyBones.Neck,
                    };
                case AvatarMaskBodyPart.Head:
                    return new[]
                    {
                        HumanBodyBones.Head, HumanBodyBones.LeftEye,
                        HumanBodyBones.RightEye, HumanBodyBones.Jaw,
                    };
                case AvatarMaskBodyPart.LeftArm:
                    return new[]
                    {
                        HumanBodyBones.LeftShoulder, HumanBodyBones.LeftUpperArm,
                        HumanBodyBones.LeftLowerArm, HumanBodyBones.LeftHand,
                    };
                case AvatarMaskBodyPart.RightArm:
                    return new[]
                    {
                        HumanBodyBones.RightShoulder, HumanBodyBones.RightUpperArm,
                        HumanBodyBones.RightLowerArm, HumanBodyBones.RightHand,
                    };
                case AvatarMaskBodyPart.LeftLeg:
                    return new[] { HumanBodyBones.LeftUpperLeg, HumanBodyBones.LeftLowerLeg };
                case AvatarMaskBodyPart.RightLeg:
                    return new[] { HumanBodyBones.RightUpperLeg, HumanBodyBones.RightLowerLeg };
                case AvatarMaskBodyPart.LeftFingers:
                    return new[]
                    {
                        HumanBodyBones.LeftThumbProximal, HumanBodyBones.LeftThumbIntermediate,
                        HumanBodyBones.LeftThumbDistal,
                        HumanBodyBones.LeftIndexProximal, HumanBodyBones.LeftIndexIntermediate,
                        HumanBodyBones.LeftIndexDistal,
                        HumanBodyBones.LeftMiddleProximal, HumanBodyBones.LeftMiddleIntermediate,
                        HumanBodyBones.LeftMiddleDistal,
                        HumanBodyBones.LeftRingProximal, HumanBodyBones.LeftRingIntermediate,
                        HumanBodyBones.LeftRingDistal,
                        HumanBodyBones.LeftLittleProximal, HumanBodyBones.LeftLittleIntermediate,
                        HumanBodyBones.LeftLittleDistal,
                    };
                case AvatarMaskBodyPart.RightFingers:
                    return new[]
                    {
                        HumanBodyBones.RightThumbProximal, HumanBodyBones.RightThumbIntermediate,
                        HumanBodyBones.RightThumbDistal,
                        HumanBodyBones.RightIndexProximal, HumanBodyBones.RightIndexIntermediate,
                        HumanBodyBones.RightIndexDistal,
                        HumanBodyBones.RightMiddleProximal, HumanBodyBones.RightMiddleIntermediate,
                        HumanBodyBones.RightMiddleDistal,
                        HumanBodyBones.RightRingProximal, HumanBodyBones.RightRingIntermediate,
                        HumanBodyBones.RightRingDistal,
                        HumanBodyBones.RightLittleProximal, HumanBodyBones.RightLittleIntermediate,
                        HumanBodyBones.RightLittleDistal,
                    };
                case AvatarMaskBodyPart.LeftFootIK:
                    return new[] { HumanBodyBones.LeftFoot, HumanBodyBones.LeftToes };
                case AvatarMaskBodyPart.RightFootIK:
                    return new[] { HumanBodyBones.RightFoot, HumanBodyBones.RightToes };
                default:
                    return new HumanBodyBones[0];
            }
        }

        public static GraphData Read(AnimatorController controller, ExportContext ctx)
        {
            var data = new GraphData();
            var layers = controller.layers;

            for (var i = 0; i < layers.Length; i++)
            {
                var layer = layers[i];
                // 同步层共用源状态机，但各层的有效片段和行为可以覆盖。
                var machineIndex = i;
                for (var depth = 0; layers[machineIndex].syncedLayerIndex >= 0; depth++)
                {
                    machineIndex = layers[machineIndex].syncedLayerIndex;
                    if (machineIndex >= layers.Length || depth >= layers.Length)
                        throw new InvalidOperationException($"控制器 {controller.name} 的同步层 {i} 引用无效");
                }
                var rootMachine = layers[machineIndex].stateMachine;
                var graph = new LayerGraph
                {
                    index = i,
                    name = layer.name,
                    defaultWeight = layer.defaultWeight,
                    additive =
                        layer.blendingMode == AnimatorLayerBlendingMode.Additive,
                };

                if (layer.avatarMask != null)
                {
                    graph.mask = new MaskRec();
                    for (var p = 0; p < (int)AvatarMaskBodyPart.LastBodyPart; p++)
                    {
                        if (layer.avatarMask.GetHumanoidBodyPartActive((AvatarMaskBodyPart)p))
                            graph.mask.humanoidParts.Add(((AvatarMaskBodyPart)p).ToString());
                    }

                    // humanoid 部分 → 骨骼路径。运行时靠这张表判断「这条骨骼曲线该不该写」，
                    // 不用在前端复刻 Unity 的 body part 语义。
                    var seenBones = new HashSet<string>();
                    foreach (var part in graph.mask.humanoidParts)
                    {
                        AvatarMaskBodyPart parsed;
                        if (!Enum.TryParse(part, out parsed)) continue;
                        foreach (var bone in BonesOf(parsed))
                        {
                            var t = ctx.animator != null ? ctx.animator.GetBoneTransform(bone) : null;
                            if (t == null) continue;
                            var path = AnimationUtility.CalculateTransformPath(t, ctx.root);
                            if (string.IsNullOrEmpty(path)) continue;
                            if (seenBones.Add(path)) graph.mask.bonePaths.Add(path);
                        }
                    }

                    for (var t = 0; t < layer.avatarMask.transformCount; t++)
                    {
                        if (layer.avatarMask.GetTransformActive(t))
                            graph.mask.transformPaths.Add(layer.avatarMask.GetTransformPath(t));
                    }
                }

                var ids = new Dictionary<AnimatorState, string>();
                var used = new HashSet<string>();
                var machinePairs = new List<KeyValuePair<AnimatorStateMachine, MachineRec>>();
                var rootRec = new MachineRec { id = layer.name, name = layer.name, parent = null };
                graph.machines.Add(rootRec);
                machinePairs.Add(new KeyValuePair<AnimatorStateMachine, MachineRec>(rootMachine, rootRec));

                CollectStates(rootMachine, layer.name, rootRec, ids, used, machinePairs, graph, ctx,
                    machineIndex == i ? null : controller);

                graph.rootMachine = rootRec.id;
                rootRec.defaultState = DefaultStateId(rootMachine, ids);
                graph.entryId = rootRec.defaultState;

                var byId = new Dictionary<string, StateRec>();
                foreach (var s in graph.states) byId[s.id] = s;

                var parentOf = new Dictionary<string, KeyValuePair<AnimatorStateMachine, MachineRec>>();
                foreach (var pair in machinePairs) parentOf[pair.Value.id] = pair;

                foreach (var pair in machinePairs)
                {
                    var machine = pair.Key;
                    var rec = pair.Value;

                    foreach (var cs in machine.states)
                    {
                        if (!ids.TryGetValue(cs.state, out var stateId)) continue;
                        if (!byId.TryGetValue(stateId, out var stateRec)) continue;
                        foreach (var t in cs.state.transitions)
                        {
                            var tr = ToTransition(t, ids, machinePairs, ctx);
                            if (tr != null) stateRec.transitions.Add(tr);
                        }
                    }

                    foreach (var t in machine.entryTransitions)
                    {
                        var tr = ToTransition(t, ids, machinePairs, ctx);
                        if (tr != null) rec.entries.Add(tr);
                    }

                    foreach (var t in machine.anyStateTransitions)
                    {
                        var tr = ToTransition(t, ids, machinePairs, ctx);
                        if (tr != null) rec.anyState.Add(tr);
                    }

                    // 从这台机器出发的转移存在父机器上
                    if (rec.parent != null && parentOf.TryGetValue(rec.parent, out var parentPair))
                    {
                        foreach (var t in parentPair.Key.GetStateMachineTransitions(machine))
                        {
                            var tr = ToTransition(t, ids, machinePairs, ctx);
                            if (tr != null)
                            {
                                tr.viaMachine = false;
                                rec.exits.Add(tr);
                            }
                        }
                    }

                    ctx.transitionCount += rec.entries.Count + rec.anyState.Count + rec.exits.Count;
                }

                data.layers.Add(graph);
            }

            return data;
        }

        static void CollectStates(AnimatorStateMachine machine, string prefix, MachineRec machineRec,
            Dictionary<AnimatorState, string> ids, HashSet<string> used,
            List<KeyValuePair<AnimatorStateMachine, MachineRec>> machinePairs, LayerGraph graph,
            ExportContext ctx, AnimatorController syncedController)
        {
            foreach (var cs in machine.states)
            {
                var baseId = prefix + "/" + cs.state.name;
                var unique = baseId;
                var n = 2;
                while (!used.Add(unique)) unique = baseId + "#" + n++;

                ids[cs.state] = unique;
                var motion = syncedController == null ? cs.state.motion :
                    syncedController.GetStateEffectiveMotion(cs.state, graph.index);
                var behaviours = syncedController == null ? cs.state.behaviours :
                    syncedController.GetStateEffectiveBehaviours(cs.state, graph.index);
                graph.states.Add(new StateRec
                {
                    id = unique,
                    name = cs.state.name,
                    machine = machineRec.id,
                    speed = cs.state.speed,
                    speedParam = cs.state.speedParameterActive ? cs.state.speedParameter : null,
                    timeParam = cs.state.timeParameterActive ? cs.state.timeParameter : null,
                    mirror = cs.state.mirror,
                    mirrorParam = cs.state.mirrorParameterActive ? cs.state.mirrorParameter : null,
                    cycleOffset = cs.state.cycleOffset,
                    cycleOffsetParam = cs.state.cycleOffsetParameterActive ? cs.state.cycleOffsetParameter : null,
                    writeDefaults = cs.state.writeDefaultValues,
                    clipKey = MotionToClipKey(motion, ctx),
                    tree = MotionToTree(motion, ctx),
                    transitions = new List<TransitionRec>(),
                    behaviours = ReadBehaviours(behaviours),
                });
            }

            foreach (var cm in machine.stateMachines)
            {
                var childBase = machineRec.id + "/" + cm.stateMachine.name;
                var childId = childBase;
                var dup = 2;
                while (machinePairs.Exists(p => p.Value.id == childId)) childId = childBase + "#" + dup++;

                var childRec = new MachineRec
                {
                    id = childId,
                    name = cm.stateMachine.name,
                    parent = machineRec.id,
                };
                graph.machines.Add(childRec);
                machinePairs.Add(new KeyValuePair<AnimatorStateMachine, MachineRec>(cm.stateMachine, childRec));

                CollectStates(cm.stateMachine, prefix + "/" + cm.stateMachine.name, childRec, ids, used,
                    machinePairs, graph, ctx, syncedController);
                childRec.defaultState = DefaultStateId(cm.stateMachine, ids);
            }
        }

        static string DefaultStateId(AnimatorStateMachine machine, Dictionary<AnimatorState, string> ids)
        {
            if (machine.defaultState != null && ids.TryGetValue(machine.defaultState, out var id)) return id;
            if (machine.states.Length > 0 && ids.TryGetValue(machine.states[0].state, out var first)) return first;
            foreach (var cm in machine.stateMachines)
            {
                var nested = DefaultStateId(cm.stateMachine, ids);
                if (!string.IsNullOrEmpty(nested)) return nested;
            }

            return string.Empty;
        }

        /**
         * 状态转移是 AnimatorStateTransition，入口 / 机器转移是 AnimatorTransition，
         * 两者共同基类是 AnimatorTransitionBase（没有继承关系，不能只写其中一个）。
         */
        static TransitionRec ToTransition(AnimatorTransitionBase t, Dictionary<AnimatorState, string> ids,
            List<KeyValuePair<AnimatorStateMachine, MachineRec>> machinePairs, ExportContext ctx)
        {
            if (t.mute) return null;

            var state = t as AnimatorStateTransition;
            var rec = new TransitionRec
            {
                duration = state != null ? state.duration : 0f,
                // 机器入口和出口的 AnimatorTransition 没有时长与中断设置。
                hasFixedDuration = state == null || state.hasFixedDuration,
                offset = state != null ? state.offset : 0f,
                interruptionSource = state != null ? state.interruptionSource.ToString() : "None",
                orderedInterruption = state != null && state.orderedInterruption,
                canTransitionToSelf = state != null && state.canTransitionToSelf,
                hasExitTime = state != null && state.hasExitTime,
                exitTime = state != null ? state.exitTime : 0f,
                // isExit 在基类上（AnimatorTransition 也有）。之前只在 AnimatorStateTransition
                // 上读，机器节点那条「退出到上层」的转移就被当成无目标的空转移丢掉了，
                // 表现是手势切走后回不来（子机退出后父机的入口转移不重跑）。
                exit = t.isExit,
            };

            if (!rec.exit && !FillTarget(rec, t, ids, machinePairs)) return null;

            FillConditions(rec, t, ctx);
            return rec;
        }

        static bool FillTarget(TransitionRec rec, AnimatorTransitionBase t, Dictionary<AnimatorState, string> ids,
            List<KeyValuePair<AnimatorStateMachine, MachineRec>> machinePairs)
        {
            if (t.destinationState != null)
            {
                string to;
                if (ids.TryGetValue(t.destinationState, out to)) rec.to = to;
            }
            else if (t.destinationStateMachine != null)
            {
                var pair = machinePairs.Find(p => p.Key == t.destinationStateMachine);
                if (pair.Value != null)
                {
                    rec.toMachine = pair.Value.id;
                    rec.viaMachine = true;
                    rec.to = pair.Value.defaultState;
                }
            }

            return !string.IsNullOrEmpty(rec.to) || !string.IsNullOrEmpty(rec.toMachine);
        }

        static void FillConditions(TransitionRec rec, AnimatorTransitionBase t, ExportContext ctx)
        {
            foreach (var c in t.conditions)
            {
                rec.conditions.Add(new CondRec
                {
                    param = c.parameter,
                    mode = ConditionMode(c.mode, ctx),
                    threshold = c.threshold,
                });
            }
        }

        static string ConditionMode(AnimatorConditionMode mode, ExportContext ctx)
        {
            switch (mode)
            {
                case AnimatorConditionMode.If: return "if";
                case AnimatorConditionMode.IfNot: return "ifNot";
                case AnimatorConditionMode.Greater: return "greater";
                case AnimatorConditionMode.Less: return "less";
                case AnimatorConditionMode.Equals: return "equals";
                case AnimatorConditionMode.NotEqual: return "notEqual";
                default:
                    ctx.unknownConditionModes.Add(((int)mode).ToString());
                    return ((int)mode).ToString(CultureInfo.InvariantCulture);
            }
        }

        static List<BehaviourRec> ReadBehaviours(StateMachineBehaviour[] behaviours)
        {
            var list = new List<BehaviourRec>();
            foreach (var behaviour in behaviours)
            {
                if (behaviour == null) continue;
                var name = behaviour.GetType().Name;
                var so = new SerializedObject(behaviour);

                if (name == "VRCAvatarParameterDriver")
                {
                    var rec = new BehaviourRec { kind = "setParams", typeName = name };
                    var arr = so.FindProperty("parameters");
                    if (arr != null && arr.isArray)
                    {
                        for (var i = 0; i < arr.arraySize; i++)
                        {
                            var el = arr.GetArrayElementAtIndex(i);
                            var elType = el.FindPropertyRelative("type")?.intValue ?? 0;
                            var op = DriverOp(elType);
                            rec.paramsList.Add(new ParamSet
                            {
                                name = el.FindPropertyRelative("name")?.stringValue ?? string.Empty,
                                op = op,
                                value = el.FindPropertyRelative("value")?.floatValue ?? 0f,
                                // 字段名是 source（反射 VRC_AvatarParameterDriver.Parameter 得到），不是 sourceParam
                                source = op == "copy" ? el.FindPropertyRelative("source")?.stringValue : null,
                                min = el.FindPropertyRelative("valueMin")?.floatValue ?? 0f,
                                max = el.FindPropertyRelative("valueMax")?.floatValue ?? 0f,
                            });
                        }
                    }

                    list.Add(rec);
                }
                else if (name == "VRCPlayableLayerControl")
                {
                    // 注意：这个组件改的是「整个播放层」的权重，不是层索引。
                    // 它的 `layer` 是 BlendableLayer 枚举（Action=0/FX=1/Gesture=2/Additive=3）。
                    list.Add(new BehaviourRec
                    {
                        kind = "setPlayableWeight",
                        typeName = name,
                        playable = PlayableName(so.FindProperty("layer")?.intValue ?? 0),
                        weight = so.FindProperty("goalWeight")?.floatValue ?? 0f,
                        duration = so.FindProperty("blendDuration")?.floatValue ?? 0f,
                    });
                }
                else if (name == "VRCAnimatorLayerControl")
                {
                    list.Add(new BehaviourRec
                    {
                        kind = "setLayerWeight",
                        typeName = name,
                        playable = PlayableName(so.FindProperty("playable")?.intValue ?? 1),
                        layerIndex = so.FindProperty("layer")?.intValue ?? 0,
                        weight = so.FindProperty("goalWeight")?.floatValue ?? 0f,
                        duration = so.FindProperty("blendDuration")?.floatValue ?? 0f,
                    });
                }
                else
                {
                    list.Add(new BehaviourRec { kind = "noop", typeName = name });
                }
            }

            return list;
        }

        // VRC_PlayableLayerControl.BlendableLayer 的顺序（实测 SDK 3.9）：
        // Action=0 / FX=1 / Gesture=2 / Additive=3
        static string PlayableName(int value)
        {
            switch (value)
            {
                case 0: return "Action";
                case 1: return "FX";
                case 2: return "Gesture";
                case 3: return "Additive";
                default: return "FX";
            }
        }

        static string DriverOp(int type)
        {
            switch (type)
            {
                case 0: return "set";
                case 1: return "add";
                case 2: return "random";
                case 3: return "copy";
                default: return "set";
            }
        }

        public static string MotionToClipKey(Motion motion, ExportContext ctx)
        {
            var clip = motion as AnimationClip;
            return clip == null ? null : ctx.RegisterClip(clip);
        }

        public static TreeRec MotionToTree(Motion motion, ExportContext ctx)
        {
            var tree = motion as BlendTree;
            if (tree == null) return null;

            var is1D = tree.blendType == BlendTreeType.Simple1D;
            var rec = new TreeRec
            {
                blendType = tree.blendType.ToString(),
                param = tree.blendParameter,
                paramY = is1D ? null : tree.blendParameterY,
            };

            if (tree.blendType == BlendTreeType.Direct)
            {
                ctx.directTreeCount++;
                using (var serialized = new SerializedObject(tree))
                    rec.normalizeBlendValues = serialized.FindProperty("m_NormalizedBlendValues")?.boolValue ?? false;
            }

            foreach (var child in tree.children)
            {
                rec.children.Add(new TreeChild
                {
                    clipKey = MotionToClipKey(child.motion, ctx),
                    tree = MotionToTree(child.motion, ctx),
                    threshold = child.threshold,
                    pos = child.position,
                    speed = child.timeScale,
                    cycleOffset = child.cycleOffset,
                    mirror = child.mirror,
                    directBlendParameter = tree.blendType == BlendTreeType.Direct ? child.directBlendParameter ?? string.Empty : null,
                });
            }

            return rec;
        }
    }
}
#endif

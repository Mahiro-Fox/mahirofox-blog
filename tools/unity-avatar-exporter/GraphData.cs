#if UNITY_EDITOR
using System.Collections.Generic;
using UnityEngine;

namespace AvatarAnimatorExporter
{
    // =====================================================================
    // 状态机图读取
    // =====================================================================

    public sealed class LayerGraph
    {
        public string controllerName;
        public int index;
        public string name;
        public float defaultWeight;
        /** m_BlendingMode == Additive；层级属性，见 WriteLayer */
        public bool additive;
        public MaskRec mask;
        public string entryId;
        public string rootMachine;
        public List<StateRec> states = new List<StateRec>();
        public List<MachineRec> machines = new List<MachineRec>();
    }

    /**
     * 子状态机。Unity 的 layer 本身就是一棵状态机树：机器有自己的入口转移（按参数挑初始 state）、
     * anyState，以及「从这台机器出发」的转移（GetStateMachineTransitions，父机器上存）。
     * VRChat 的 Input Converter 就是靠「state 的 exit 转移 → 机器转移 → 目标机器入口转移」
     * 这条链把手势翻译成参数，拍平成一层 state 列表会把 477 条 exit 转移全丢掉。
     */
    public sealed class MachineRec
    {
        public string id;
        public string name;
        public string parent;
        public string defaultState;
        public List<TransitionRec> entries = new List<TransitionRec>();
        public List<TransitionRec> anyState = new List<TransitionRec>();
        public List<TransitionRec> exits = new List<TransitionRec>();
    }

    public sealed class MaskRec
    {
        public List<string> humanoidParts = new List<string>();
        /** humanoidParts 展开后的骨骼路径（AvatarMaskBodyPart → HumanBodyBones） */
        public List<string> bonePaths = new List<string>();
        public List<string> transformPaths = new List<string>();
    }

    public sealed class StateRec
    {
        public string id;
        public string name;
        /** 所属子状态机 id */
        public string machine;
        public float speed;
        public string speedParam;
        /** Unity 的 Motion Time 参数：state 时间由该参数（0–1）给定，而不是由 delta 推进 */
        public string timeParam;
        public bool mirror;
        public string mirrorParam;
        public float cycleOffset;
        public string cycleOffsetParam;
        public bool writeDefaults;
        public string clipKey;
        public TreeRec tree;
        public List<TransitionRec> transitions = new List<TransitionRec>();
        public List<BehaviourRec> behaviours = new List<BehaviourRec>();
    }

    public sealed class TransitionRec
    {
        public string to;
        /** 目标是子状态机时填机器 id；运行时走该机器的入口转移，而不是直接跳到默认 state */
        public string toMachine;
        public float duration;
        public bool hasFixedDuration;
        public float offset;
        public string interruptionSource;
        public bool orderedInterruption;
        public bool canTransitionToSelf;
        public bool hasExitTime;
        public float exitTime;
        /** isExit：这条转移是「退出当前子状态机」，目标由机器的 exits 决定 */
        public bool exit;
        public bool viaMachine;
        public List<CondRec> conditions = new List<CondRec>();
    }

    public struct CondRec
    {
        public string param;
        public string mode;
        public float threshold;
    }

    public sealed class BehaviourRec
    {
        public string kind;
        public string typeName;
        public List<ParamSet> paramsList = new List<ParamSet>();
        public int layerIndex;
        /** VRCPlayableLayerControl / VRCAnimatorLayerControl 的 playable 枚举名 */
        public string playable;
        public float weight;
        public float duration;
    }

    public struct ParamSet
    {
        public string name;
        public string op;
        public float value;
        /** op = copy 时的来源参数名 */
        public string source;
        /** op = random 时的取值区间 */
        public float min;
        public float max;
    }

    public sealed class TreeRec
    {
        /** Simple1D / SimpleDirectional2D / FreeformDirectional2D / FreeformCartesian2D / Direct */
        public string blendType;
        public bool normalizeBlendValues;
        public string param;
        public string paramY;
        public List<TreeChild> children = new List<TreeChild>();
    }

    public sealed class TreeChild
    {
        public string clipKey;
        public TreeRec tree;
        public float threshold;
        public Vector2 pos;
        public float speed = 1f;
        public float cycleOffset;
        public bool mirror;
        public string directBlendParameter;
    }

    public sealed class GraphData
    {
        public List<LayerGraph> layers = new List<LayerGraph>();
    }
}
#endif

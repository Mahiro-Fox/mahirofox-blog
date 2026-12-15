/**
 * 单层状态机：子状态机、转移判定、状态时间、crossfade、BlendTree。
 *
 * 与 Unity 对齐的口径（见 docs/avatar-animator-runtime.md §6.2）：
 * - 时间：`stateTime += dt * speed`；`speedParam` 存在时再乘参数值。
 * - 归一化时间：loop clip 用 `(t % duration) / duration`，单次 clip 用 `min(1, t / duration)`；
 *   长度为 0 的 clip 视为已到末尾（`c__khr_hat_on` 就是这种）。BlendTree 用最长子 clip 的时长。
 * - 判定顺序：本机器 anyState → 当前 state 的 transitions → state 的 exit 转移。
 *   命中 exit 时按「机器的 exits → 目标机器的 entries」继续走，这是 Unity 子状态机的语义，
 *   VRChat 的 Input Converter（手势 → EM_EMOTE_SELECT_x）完全靠这条链。
 * - `hasExitTime` 为真时必须满足归一化时间。
 * - `duration > 0` 的转移进入 crossfade：源 state 继续推进，权重按 `elapsed / duration` 线性交接。
 * - 每帧都会 tick，不管层权重是多少：权重 0 只代表不写骨骼，`setParams` 必须照常执行
 *   （koharu 的 6 个 GATE 层权重全是 0，它们靠改参数驱动别的层）。
 */

import { sampleTree } from './blend-tree';
import type {
  BundleClip,
  BundleLayer,
  BundleMachine,
  BundleState,
  BundleTransition,
  Motion,
  TransitionCondition,
} from './types';

export interface Contribution {
  clip: BundleClip;
  /** 已经按 loop 取模后的时间 */
  time: number;
  weight: number;
}

export interface LayerHost {
  clip(key: string): BundleClip | null;
  getParam(name: string): number;
  setParam(name: string, value: number): void;
  consumeTrigger(name: string): void;
  /** 控制器内某层权重（VRCAnimatorLayerControl），M4 接 */
  onLayerWeight?(
    playable: string,
    layer: number,
    weight: number,
    duration: number
  ): void;
  /** 播放层权重（VRCPlayableLayerControl），M3 接 */
  onPlayableWeight?(playable: string, weight: number, duration: number): void;
  /** 未实现的 setParams op（copy 缺 source / random）计数，不静默 */
  onUnsupported?(what: string): void;
  /**
   * writeDefaults：离开 `leaving` 进入 `entering` 时需要写回静止值的槽位。
   * 取「leaving 的 motion 写过、entering 不写」的槽位（由 animator 用绑定表换算并缓存）。
   */
  writeBackSlots?(leaving: BundleState, entering: BundleState): number[];
  /** 该 state 的 motion 会写到的槽位（修正「淡出收尾时被同帧新状态接走」的过滤用） */
  animatedSlots?(state: BundleState): number[];
}

export interface ResetRequest {
  /** 该 state 没有动画、需要写回静止值的槽位 */
  slots: number[];
  /** 这份静止值的权重（已乘层权重与 crossfade 进度） */
  weight: number;
}

export interface LayerSnapshot {
  state: string;
  stateName: string;
  machine: string;
  normalized: number;
  transition: { from: string; to: string; progress: number } | null;
}

export interface LayerRuntime {
  readonly layer: BundleLayer;
  update(delta: number, host: LayerHost, layerWeight: number): Contribution[];
  snapshot(): LayerSnapshot;
  /**
   * 当前 state 还有没有「可能走掉」的转移：任一转移条件此刻成立（`hasExitTime` 的
   * 只要求条件成立，时间到了自然会走）就算能走。
   *
   * 用来区分「正在收尾」和「卡死」：AFK 退出链里 `Exit Motion` 是
   * `hasExitTime = 1 + Dummy ifNot 0`，条件成立 → 能走；而 emote 播到一半被清 0 时
   * `Prepare standing` 的出口全是 `VRCEmote == 1..8`，一条都不成立 → 卡死。
   * Action 播放层的门控只该在「卡死」时收权，否则退出动画会被整层掐掉。
   */
  canProgress(host: LayerHost): boolean;
  /** 本帧的 writeDefaults「写回静止值」请求（按帧给出，只在离开状态/过渡期间产生） */
  takeResets(): ResetRequest[] | null;
  reset(): void;
}

interface Fade {
  fromId: string;
  fromTime: number;
  elapsed: number;
  duration: number;
  /** writeDefaults：淡出状态动过、新状态不动的槽位（按进度 p 写回静止值） */
  resetSlots: number[] | null;
}

const EPS = 1e-4;

/** 已经报过的 BlendTree 兜底类型，避免每帧重复计数 */
const reportedTrees = new Set<string>();

function motionClips(motion: Motion | null, host: LayerHost): BundleClip[] {
  if (!motion) return [];
  if (motion.kind === 'clip') {
    const clip = host.clip(motion.clip);
    return clip ? [clip] : [];
  }
  const clips: BundleClip[] = [];
  for (const child of motion.children) {
    const childMotion = child.motion;
    if (!childMotion || childMotion.kind !== 'clip') continue;
    const clip = host.clip(childMotion.clip);
    if (clip) clips.push(clip);
  }
  return clips;
}

function speedOf(state: BundleState, host: LayerHost): number {
  if (!state.speedParam) return state.speed;
  return state.speed * host.getParam(state.speedParam);
}

/**
 * Motion Time 参数（`state.timeParam`）给出的归一化时间，没有则返回 null。
 *
 * Unity 里勾上 Motion Time 后，state 的播放位置不再由时间推进，而是
 * `参数值 × 运动长度`（参数是 0–1 的归一化值）。eku 的 `BreastSize` / `Thigh`
 * 与手势层的 `GestureLeftWeight` 全靠这条：clip 本身只有几十毫秒，
 * 不这么算就是「一进 state 立刻播到末帧、之后怎么拖参数都不动」。
 */
function motionTimeOf(state: BundleState, host: LayerHost): number | null {
  if (!state.timeParam) return null;
  const value = host.getParam(state.timeParam);
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * 归一化时间。BlendTree 用最长子 clip 的时长（Unity 的 state 长度取子运动的最大值），
 * 循环与否看该 state 里时长最长的那条 clip。
 *
 * Motion Time 参数存在时归一化时间就是参数值本身（Unity 语义），
 * `hasExitTime` 的判定也跟着走参数的进度，而不是实际经过的时间。
 */
function normalizedTime(
  state: BundleState,
  time: number,
  host: LayerHost
): number {
  const motion = motionTimeOf(state, host);
  if (motion !== null) return motion;

  const clips = motionClips(state.motion, host);
  let longest = 0;
  let loop = false;
  for (const clip of clips) {
    if (clip.duration > longest) {
      longest = clip.duration;
      loop = clip.loop;
    }
  }
  if (longest <= 0) return 1;
  return loop ? (time % longest) / longest : Math.min(1, time / longest);
}

function testCondition(
  condition: TransitionCondition,
  host: LayerHost
): boolean {
  const value = host.getParam(condition.param);
  switch (condition.mode) {
    case 'if':
      return value !== 0;
    case 'ifNot':
      return value === 0;
    case 'greater':
      return value > condition.threshold;
    case 'less':
      return value < condition.threshold;
    case 'equals':
      return Math.round(value) === Math.round(condition.threshold);
    case 'notEqual':
      return Math.round(value) !== Math.round(condition.threshold);
    default:
      // 导出器见过 m_ConditionMode: 7 这类未知枚举，按「不满足」处理而不是猜
      return false;
  }
}

function conditionsMet(transition: BundleTransition, host: LayerHost): boolean {
  for (const condition of transition.conditions) {
    if (!testCondition(condition, host)) return false;
  }
  return true;
}

function matches(
  transition: BundleTransition,
  state: BundleState,
  time: number,
  host: LayerHost
): boolean {
  if (!conditionsMet(transition, host)) return false;
  if (transition.hasExitTime) {
    const exit = Math.min(1, Math.max(0, transition.exitTime));
    if (normalizedTime(state, time, host) < exit) return false;
  }
  return true;
}

export function createLayerRuntime(layer: BundleLayer): LayerRuntime {
  const machines: Record<string, BundleMachine> = layer.machines ?? {};
  const rootMachine = layer.root ?? '';

  let currentId = layer.entry;
  let currentMachine = layer.states[currentId]?.machine ?? rootMachine;
  let stateTime = 0;
  let fade: Fade | null = null;
  let frameResets: ResetRequest[] = [];
  /** 本帧发起的一次性写回（瞬时转移、淡出收尾） */
  let frameOneShots: number[][] = [];
  let initializing = false;
  let started = false;
  let snapshot: LayerSnapshot = {
    state: currentId,
    stateName: layer.states[currentId]?.name ?? currentId,
    machine: currentMachine,
    normalized: 0,
    transition: null,
  };

  function currentState(): BundleState | undefined {
    return layer.states[currentId];
  }

  function runBehaviours(state: BundleState, host: LayerHost) {
    for (const behaviour of state.behaviours ?? []) {
      if (behaviour.kind === 'setParams') {
        for (const param of behaviour.params) {
          if (param.op === 'set') host.setParam(param.name, param.value);
          else if (param.op === 'add')
            host.setParam(param.name, host.getParam(param.name) + param.value);
          else if (param.op === 'copy') {
            // copy 的字段名在 SDK 里是 source（反射 VRC_AvatarParameterDriver.Parameter 确认）
            if (param.source)
              host.setParam(param.name, host.getParam(param.source));
            else host.onUnsupported?.('setParams:copy(noSource)');
          } else if (param.op === 'random') {
            const min = param.min ?? 0;
            const max = param.max ?? 1;
            host.setParam(param.name, min + Math.random() * (max - min));
          } else host.onUnsupported?.(`setParams:${param.op}`);
        }
        continue;
      }
      if (behaviour.kind === 'setLayerWeight') {
        if (host.onLayerWeight) {
          host.onLayerWeight(
            behaviour.playable,
            behaviour.layer,
            behaviour.weight,
            behaviour.duration
          );
        } else {
          host.onUnsupported?.('setLayerWeight');
        }
        continue;
      }
      if (behaviour.kind === 'setPlayableWeight') {
        if (host.onPlayableWeight) {
          host.onPlayableWeight(
            behaviour.playable,
            behaviour.weight,
            behaviour.duration
          );
        } else {
          host.onUnsupported?.('setPlayableWeight');
        }
      }
    }
  }

  function consumeConditions(transition: BundleTransition, host: LayerHost) {
    for (const condition of transition.conditions)
      host.consumeTrigger(condition.param);
  }

  /** 切到某个 state；duration > 0 时进入 crossfade */
  function enterState(
    toId: string,
    duration: number,
    host: LayerHost,
    transition: BundleTransition | null
  ): boolean {
    const target = layer.states[toId];
    if (!target) return false;

    const fromId = currentId;
    const fromTime = stateTime;

    if (transition) consumeConditions(transition, host);
    runBehaviours(target, host);

    // writeDefaults：离开一个写动画的状态时，把它动过、而新状态不动的槽位写回静止值。
    // 只在「离开」这一刻（过渡期间按进度混合，或瞬时写一次）发生，不做持续写回：
    // eku 的 FX 里 Left Hand / Right Hand / Head_Contact_Facial / AFK 都有 0 曲线的空 state，
    // 它们和 Facial 层共用同一批脸部 morph；持续写回会让这些层每帧把脸擦成默认值。
    let resetSlots: number[] | null = null;
    const leaving = layer.states[fromId];
    if (
      !initializing &&
      leaving &&
      fromId !== toId &&
      target.writeDefaults &&
      host.writeBackSlots
    ) {
      const slots = host.writeBackSlots(leaving, target);
      if (slots.length > 0) resetSlots = slots;
    }

    currentId = toId;
    currentMachine = target.machine ?? currentMachine;
    stateTime = 0;

    if (duration > EPS) {
      fade = { fromId, fromTime, elapsed: 0, duration, resetSlots };
    } else {
      fade = null;
      if (resetSlots) frameOneShots.push(resetSlots);
    }
    return true;
  }

  /**
   * 采纳一条转移。目标是子状态机（`toMachine`）时必须走「进入机器」，
   * 由机器自己的入口转移挑 state —— 直接跳到机器默认 state 会漏掉入口 state 上的行为。
   *
   * koharu 的 AFK 就是这条：`IDLE Stand` 的转移目标是 `Standing AFK` 机器，
   * 真正把 Action 播放层抬到 1 的是机器入口 state `AFK Entering` 上的
   * `VRCPlayableLayerControl`。跳过入口直接落到默认 state（`Enter Motion`）时，
   * 权重永远起不来 —— 表现就是「AFK 开了、脸在动、身体不动」。
   * 同一类问题也压着 `Jump and Fall`、手势 `Set N`、Input Converter 的 EMOTE 分支。
   */
  function takeTransition(
    transition: BundleTransition,
    host: LayerHost
  ): boolean {
    if (!transition.toMachine)
      return enterState(transition.to, transition.duration, host, transition);

    consumeConditions(transition, host);
    if (enterMachine(transition.toMachine, transition.duration, host))
      return true;
    // 机器表里没有（导出残缺）时退回默认 state，至少别原地不动
    return enterState(transition.to, transition.duration, host, null);
  }

  /** 进入某台机器：按它的入口转移挑 state，全不满足就用 default */
  function enterMachine(
    machineId: string,
    duration: number,
    host: LayerHost,
    depth = 0
  ): boolean {
    if (depth > 8) return false;
    const machine = machines[machineId];
    if (!machine) return false;

    for (const entry of machine.entries) {
      if (!conditionsMet(entry, host)) continue;
      if (entry.toMachine)
        return enterMachine(entry.toMachine, duration, host, depth + 1);
      if (entry.to) return enterState(entry.to, duration, host, entry);
    }

    if (machine.default && layer.states[machine.default]) {
      return enterState(machine.default, duration, host, null);
    }
    currentMachine = machineId;
    return false;
  }

  /**
   * 退出当前机器：顺着 exits 找到目标，找不到就往上冒泡。
   *
   * 两级语义，少一步就会走错分支（koharu 的 emote 链路踩过）：
   * 1. 机器上的「退出到上层」转移（`exit: true`，无目标）不是直接重进父机器，
   *    而是**先去父机器的 exits 里找目标**。`Onshot emote group 1` 退到
   *    `Custom Standing Emote` 后，后者有一条无条件的 exit → `ACTION/IDLE Stand`；
   *    直接重跑父机器入口的话，`VRCEmote` 还在范围里，会立刻又挑回 `Prepare standing`，
   *    Action 播放层权重就永远压不回去。
   * 2. 一路冒到「没有任何 exits 的机器」才重跑它的入口转移。手势层就是这个形状：
   *    `Set N` 的 exit-up 冒到根机器 `Hand L`（exits 为空），重跑入口转移后
   *    按新的 `GestureLeft` 挑下一个手势 state。
   */
  function exitMachine(host: LayerHost): boolean {
    let machineId = currentMachine;
    let duration = 0;
    let depth = 0;
    while (machineId && depth++ < 8) {
      const machine = machines[machineId];
      if (!machine) return false;

      let bubbled = false;
      for (const exit of machine.exits) {
        if (!conditionsMet(exit, host)) continue;
        if (exit.toMachine || exit.to) return takeTransition(exit, host);
        if (exit.exit) {
          // 冒到父机器，先看父机器自己的 exits
          duration = exit.duration;
          bubbled = true;
          break;
        }
      }

      // 这一层没有可用 exit：只有「压根没有 exits」才回退到重跑父机器入口转移
      if (!bubbled && machine.exits.length === 0) {
        const parent = machine.parent;
        return enterMachine(
          parent && machines[parent] ? parent : machineId,
          duration,
          host
        );
      }

      machineId = machine.parent ?? '';
    }
    return false;
  }

  /**
   * 当前 state 所在的机器链（由内到外）。
   * Unity 的 AnyState 转移对**该机器内所有 state**生效，包含嵌套子机器的 state ——
   * koharu 的手势层就是靠 `Hand L` 根机器上的 AnyState 把嵌套 `Set N` 里的手
   * 拽到 `Tracking Lock`（`CN_IS_ACTION_ACTIVE` 为真时）。只看当前机器会漏掉这条，
   * 表现是「播 emote / AFK 时手势还在动」。
   */
  function machineChain(machineId: string): BundleMachine[] {
    const chain: BundleMachine[] = [];
    let id = machineId;
    let guard = 0;
    while (id && guard++ < 8) {
      const machine = machines[id];
      if (!machine) break;
      chain.push(machine);
      id = machine.parent ?? '';
    }
    return chain;
  }

  function pickMove(
    state: BundleState,
    time: number,
    host: LayerHost
  ): BundleTransition | 'exit' | null {
    for (const machine of machineChain(currentMachine)) {
      for (const transition of machine.anyState) {
        if (transition.to === currentId) continue;
        if (matches(transition, state, time, host)) return transition;
      }
    }
    for (const transition of state.transitions) {
      if (transition.exit) {
        if (matches(transition, state, time, host)) return 'exit';
        continue;
      }
      if (transition.to === currentId) continue;
      if (matches(transition, state, time, host)) return transition;
    }
    return null;
  }

  /** 把一次性写回槽位过滤掉当前状态会写的槽位，再按权重记成本帧请求 */
  function pushOneShots(weight: number, active: BundleState, host: LayerHost) {
    if (frameOneShots.length === 0) return;
    if (weight <= EPS) {
      frameOneShots = [];
      return;
    }
    let animated: Set<number> | null = null;
    if (host.animatedSlots) {
      animated = new Set(host.animatedSlots(active));
    }
    for (const slots of frameOneShots) {
      if (!animated) {
        frameResets.push({ slots, weight });
        continue;
      }
      const filtered = slots.filter((index) => !animated!.has(index));
      if (filtered.length > 0) frameResets.push({ slots: filtered, weight });
    }
    frameOneShots = [];
  }

  function pushState(
    out: Contribution[],
    state: BundleState,
    time: number,
    weight: number,
    host: LayerHost
  ) {
    if (weight <= EPS) return;
    const motion = state.motion;
    if (!motion) return;

    if (motion.kind === 'clip') {
      const clip = host.clip(motion.clip);
      if (!clip) return;
      // Motion Time：参数值直接给出归一化位置，不看 stateTime
      const motionTime = motionTimeOf(state, host);
      const at =
        motionTime !== null
          ? motionTime * clip.duration
          : clip.loop && clip.duration > 0
            ? time % clip.duration
            : time;
      out.push({ clip, time: at, weight });
      return;
    }

    const { samples, fallback } = sampleTree(motion, (name) =>
      host.getParam(name)
    );
    if (fallback && !reportedTrees.has(`${fallback}:${motion.param}`)) {
      reportedTrees.add(`${fallback}:${motion.param}`);
      host.onUnsupported?.(`tree:${fallback}`);
    }

    const motionTime = motionTimeOf(state, host);
    for (const sample of samples) {
      const clip = host.clip(sample.clip);
      if (!clip) continue;
      // 子节点的 timeScale 只缩放它自己的播放速率，不带动兄弟节点
      let local = time * sample.speed;
      if (motionTime !== null) local = motionTime * clip.duration;
      else if (clip.loop && clip.duration > 0) local %= clip.duration;
      out.push({
        clip,
        time: local,
        weight: weight * sample.weight,
      });
    }
  }

  function update(
    delta: number,
    host: LayerHost,
    layerWeight: number
  ): Contribution[] {
    frameResets = [];
    frameOneShots = [];
    if (!started) {
      started = true;
      // 首次 tick 才算「进入 layer」：走根机器的入口转移，并执行初始 state 的行为
      if (rootMachine && machines[rootMachine]) {
        initializing = true;
        if (!enterMachine(rootMachine, 0, host))
          runBehaviours(currentState() ?? ({} as BundleState), host);
        initializing = false;
      } else if (currentState()) {
        runBehaviours(currentState()!, host);
      }
    }

    const state = currentState();
    if (!state) return [];

    stateTime += delta * speedOf(state, host);
    if (fade) {
      const from = layer.states[fade.fromId];
      if (from) fade.fromTime += delta * speedOf(from, host);
      fade.elapsed += delta;
    }

    if (fade && fade.elapsed < fade.duration) {
      // 过渡进行中：不判定新转移
    } else {
      if (fade) {
        // 淡出收尾：把淡出状态动过的槽位按满权重写回一次静止值（否则停在最后一帧的残留值上）
        if (fade.resetSlots && fade.resetSlots.length > 0)
          frameOneShots.push(fade.resetSlots);
        fade = null;
      }
      const move = pickMove(state, stateTime, host);
      if (move === 'exit') exitMachine(host);
      else if (move) takeTransition(move, host);
    }

    const active = currentState();
    if (!active) return [];

    const out: Contribution[] = [];
    if (fade) {
      const progress =
        fade.duration > 0 ? Math.min(1, fade.elapsed / fade.duration) : 1;
      const from = layer.states[fade.fromId];
      if (from)
        pushState(out, from, fade.fromTime, layerWeight * (1 - progress), host);
      // 过渡中：淡出状态的动画 (1-p) 与静止值 p 相加，权重和恒为 1 → 线性滑回默认值
      if (fade.resetSlots && fade.resetSlots.length > 0)
        frameResets.push({
          slots: fade.resetSlots,
          weight: layerWeight * progress,
        });
      pushState(out, active, stateTime, layerWeight * progress, host);
      pushOneShots(layerWeight, active, host);
      snapshot = {
        state: currentId,
        stateName: active.name,
        machine: currentMachine,
        normalized: normalizedTime(active, stateTime, host),
        transition: {
          from: from?.name ?? fade.fromId,
          to: active.name,
          progress,
        },
      };
    } else {
      pushState(out, active, stateTime, layerWeight, host);
      pushOneShots(layerWeight, active, host);
      snapshot = {
        state: currentId,
        stateName: active.name,
        machine: currentMachine,
        normalized: normalizedTime(active, stateTime, host),
        transition: null,
      };
    }

    return out;
  }

  return {
    layer,
    update,
    snapshot: () => snapshot,
    canProgress(host: LayerHost) {
      const state = currentState();
      if (!state) return false;
      // 过渡进行中：等淡完自然会重新判定
      if (fade) return true;
      for (const machine of machineChain(currentMachine)) {
        for (const transition of machine.anyState) {
          if (transition.to === currentId) continue;
          if (conditionsMet(transition, host)) return true;
        }
      }
      for (const transition of state.transitions) {
        // 时间条件不参与：条件成立就说明「时间一到就会走」
        if (conditionsMet(transition, host)) return true;
      }
      return false;
    },
    takeResets() {
      return frameResets.length > 0 ? frameResets : null;
    },
    reset() {
      currentId = layer.entry;
      currentMachine = layer.states[currentId]?.machine ?? rootMachine;
      stateTime = 0;
      fade = null;
      frameResets = [];
      frameOneShots = [];
      initializing = false;
      started = false;
      snapshot = {
        state: currentId,
        stateName: layer.states[currentId]?.name ?? currentId,
        machine: currentMachine,
        normalized: 0,
        transition: null,
      };
    },
  };
}

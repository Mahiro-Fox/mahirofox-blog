import { findDanglingRefs, summarize, type NodeIndex } from '../bundle';
import type { AvatarBundle, BundleTransition, Motion } from '../types';

/** 只记录潜在不兼容的位置，不能据此推断某个状态一定会进入。 */
export function auditAnimator(bundle: AvatarBundle, index: NodeIndex) {
  const nested = new Set<string>();
  const mirror: string[] = [];
  const reverse: string[] = [];
  const loopExit: string[] = [];
  const unsupportedTrees = new Set<string>();
  const missingClips = new Set<string>();
  let treeCount = 0;
  let nestedCount = 0;
  let writeDefaults = 0;
  const timing = {
    seconds: 0,
    normalized: 0,
    targetOffsets: 0,
    interruptible: 0,
    selfAllowed: 0,
    stateOffsets: 0,
    childOffsets: 0,
    mirroredChildren: 0,
    directChildren: 0,
  };
  function inspectTransitions(transitions: BundleTransition[]) {
    for (const t of transitions) {
      if (t.hasFixedDuration === false) timing.normalized++;
      else timing.seconds++;
      if (t.offset) timing.targetOffsets++;
      if (t.interruptionSource && t.interruptionSource !== 'None')
        timing.interruptible++;
      if (t.canTransitionToSelf) timing.selfAllowed++;
    }
  }
  function visit(motion: Motion | null, path: string, depth: number) {
    if (!motion) return;
    if (motion.kind === 'clip') {
      if (depth && !bundle.clips[motion.clip])
        missingClips.add(path + ' → ' + motion.clip);
      return;
    }
    treeCount++;
    if (depth) {
      nestedCount++;
      nested.add(path);
    }
    if (
      motion.blendType === 'Direct' &&
      motion.children.some((child) => !child.directBlendParameter)
    )
      unsupportedTrees.add(path + ' → ' + motion.blendType);
    for (const child of motion.children) {
      if (child.cycleOffset) timing.childOffsets++;
      if (child.mirror) timing.mirroredChildren++;
      if (child.directBlendParameter !== undefined) timing.directChildren++;
      visit(child.motion, path, depth + 1);
    }
  }
  for (const playable of bundle.playables)
    for (const layer of playable.layers) {
      for (const machine of Object.values(layer.machines)) {
        inspectTransitions(machine.entries);
        inspectTransitions(machine.anyState);
        inspectTransitions(machine.exits);
      }
      for (const [id, state] of Object.entries(layer.states)) {
        inspectTransitions(state.transitions);
        if (state.cycleOffset || state.cycleOffsetParam) timing.stateOffsets++;
        const path = playable.id + '/' + id;
        visit(state.motion, path, 0);
        if (state.writeDefaults) writeDefaults++;
        if (state.mirror) mirror.push(path);
        if (state.speed < 0) reverse.push(path);
        const clip =
          state.motion?.kind === 'clip'
            ? bundle.clips[state.motion.clip]
            : null;
        if (
          clip?.loop &&
          clip.duration > 0 &&
          !state.timeParam &&
          state.transitions.some((t) => t.hasExitTime && t.exitTime >= 1)
        )
          loopExit.push(path);
      }
    }
  const paths = new Set(Object.values(bundle.avatar.humanoid ?? {}));
  for (const clip of Object.values(bundle.clips))
    for (const c of clip.curves)
      if (c.ch === 'rot' || c.ch === 'pos' || c.ch === 'scale')
        paths.add(c.path);
  for (const c of bundle.constraints ?? []) {
    paths.add(c.target);
    for (const s of c.sources) paths.add(s.path);
  }
  return {
    ...summarize(bundle),
    version: bundle.version,
    timing: bundle.version >= 10 ? timing : null,
    treeCount,
    nestedCount,
    writeDefaults,
    nested: [...nested],
    mirror,
    reverse,
    loopExit,
    unsupportedTrees: [...unsupportedTrees],
    dangling: [...findDanglingRefs(bundle), ...missingClips],
    missingPaths: [...paths].filter((p) => !index.nodes.has(p)),
    duplicates: index.duplicates,
    unsupportedConstraints: [
      ...new Set(
        bundle.constraints
          ?.filter((c) => c.active && (c.kind === 'aim' || c.kind === 'scale'))
          .map((c) => c.kind)
      ),
    ],
  };
}

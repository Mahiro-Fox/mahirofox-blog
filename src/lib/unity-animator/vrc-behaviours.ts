/** VRChat 状态进入行为按导出顺序同步执行，后续层在同一帧可读到新参数。 */
import type { LayerHost } from './state-machine';
import type { BundleState } from './types';

export function runVrcBehaviours(state: BundleState, host: LayerHost) {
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

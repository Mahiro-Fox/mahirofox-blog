import { Object3D, Quaternion, Ray, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createBoneDrag } from '@/lib/model/bone-drag';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import type { BundleInteractions } from '@/lib/unity-animator/interactions';
import { createParams } from '@/lib/unity-animator/params';
import { makeBundle } from '../unity-animator/fixtures';

type Config = BundleInteractions['physBones'][number];
const normal = new Vector3(0, 0, -1);
const ray = (x: number) => new Ray(new Vector3(x, 0.8, 3), normal);
function setup(changes: Partial<Config> = {}, trailing = false) {
  const host = new Object3D(),
    bone = new Object3D(),
    tip = new Object3D();
  bone.name = 'Bone';
  tip.name = 'Tip';
  host.add(bone);
  bone.add(tip);
  tip.position.y = 1;
  bone.matrixAutoUpdate = false;
  const params = createParams(
    makeBundle({
      params: [
        { name: 'PB_IsGrabbed', type: 'bool', default: 0 },
        { name: 'PB_Angle', type: 'float', default: 0.1 },
      ],
    })
  );
  const limits = {
    maxAngleX: 30,
    maxAngleZ: 10,
    limitRotation: [0, 0, 0, 1] as [number, number, number, number],
  };
  const config: Config = {
    ...limits,
    root: 'Bone',
    path: '',
    enabled: true,
    active: true,
    parameter: 'PB',
    radius: 0.1,
    limitType: 'Angle',
    multiChildType: 'First',
    endpointPosition: [0, 1, 0],
    ignoreTransforms: [],
    ignoreOtherPhysBones: true,
    allowGrabbing: 'Other',
    grabFilter: { allowOthers: true, allowSelf: false },
    grabMovement: 0.5,
    snapToHand: false,
    chains: [
      {
        spring: 0,
        joints: [
          { ...limits, path: 'Bone', ratio: 0, radius: 0.1 },
          { path: 'Bone/Tip', endpoint: true },
        ],
      },
    ],
    ...changes,
  };
  const settings = { stiffness: 1, dragForce: 0.2 };
  const springs = new Map([[bone, { child: tip, settings }]]);
  if (trailing) {
    const end = new Object3D();
    end.name = 'End';
    end.position.y = 1;
    tip.add(end);
    springs.set(tip, { child: end, settings });
    config.chains[0].joints.splice(
      1,
      1,
      { ...limits, path: 'Bone/Tip', ratio: 0.5, radius: 0.1 },
      { path: 'Bone/Tip/End', endpoint: true }
    );
  }
  const drag = createBoneDrag(
    [config],
    buildNodeIndex(host),
    springs,
    params,
    {}
  );
  function pull() {
    const hit = drag.pick(ray(0), normal);
    if (!hit) throw Error('没有命中骨段');
    drag.begin(hit);
    drag.move(ray(2));
    drag.finish(0.1);
  }
  return { bone, tip, host, params, drag, pull };
}
describe('动骨交互', () => {
  it('快速松手保留角速度，摆过中位后逐渐停下', () => {
    const { drag, bone } = setup();
    drag.begin(drag.pick(ray(0), normal)!);
    drag.move(ray(0.35));
    drag.finish(1 / 60);
    const start = bone.rotation.z;
    drag.release();
    drag.restore();
    drag.finish(1 / 60);
    expect(bone.rotation.z).toBeLessThan(start);
    let crossed = false;
    for (let i = 0; i < 120; i++) {
      drag.restore();
      drag.finish(1 / 60);
      if (bone.rotation.z > 0.01) crossed = true;
    }
    expect(crossed).toBe(true);
    expect(bone.rotation.z).toBeCloseTo(0, 3);
  });
  it('同帧甩动后松手也有惯性，抓住中段时末节滞后，取消后还原整链', () => {
    const { drag, bone, tip } = setup({}, true);
    drag.begin(drag.pick(ray(0), normal)!);
    drag.release(ray(0.3));
    drag.finish(1 / 60);
    expect(bone.rotation.z).toBeLessThan(0);
    expect(tip.rotation.z).toBeGreaterThan(0);
    drag.cancel();
    expect(bone.rotation.z).toBeCloseTo(0);
    expect(tip.rotation.z).toBeCloseTo(0);
  });
  it('过滤禁止抓取、隐藏和射线未命中的骨段', () => {
    for (const config of [
      { allowGrabbing: 'False' as const },
      { enabled: false },
      { grabFilter: { allowSelf: true, allowOthers: false } },
    ]) {
      expect(setup(config).drag.pick(ray(0), normal)).toBeNull();
    }
    const { host, drag } = setup();
    expect(drag.pick(ray(0.2), normal)).toBeNull();
    host.visible = false;
    expect(drag.pick(ray(0), normal)).toBeNull();
  });
  it('保持长度并限制转角，释放参数后回到实时动画姿势', () => {
    const { drag, bone, tip, params, pull } = setup();
    pull();
    const angle = bone.quaternion.angleTo(new Quaternion());
    expect(angle).toBeGreaterThan(0.3);
    expect(angle).toBeLessThanOrEqual(Math.PI / 6);
    expect(tip.getWorldPosition(new Vector3()).length()).toBeCloseTo(1);
    expect(params.get('PB_IsGrabbed')).toBe(1);
    expect(params.get('PB_Angle')).toBeCloseTo(angle / Math.PI);
    drag.release();
    expect(params.get('PB_IsGrabbed')).toBe(0);
    expect(params.get('PB_Angle')).toBe(0.1);
    drag.restore();
    expect(bone.quaternion.angleTo(new Quaternion())).toBeCloseTo(0);
    const animated = new Quaternion().setFromAxisAngle(
      new Vector3(1, 0, 0),
      0.4
    );
    bone.quaternion.copy(animated);
    drag.finish(1 / 60);
    expect(bone.quaternion.angleTo(animated)).toBeGreaterThan(0.2);
    for (let i = 0; i < 120; i++) {
      drag.restore();
      drag.finish(1 / 60);
    }
    expect(bone.quaternion.angleTo(animated)).toBeCloseTo(0);
  });
  it('铰链阻止横向偏转，极角使用独立的 Z 限制，取消立即清除偏移', () => {
    const hinge = setup({ limitType: 'Hinge' });
    hinge.pull();
    expect(hinge.bone.quaternion.angleTo(new Quaternion())).toBeCloseTo(0);
    const polar = setup({ limitType: 'Polar' });
    polar.pull();
    expect(polar.bone.quaternion.angleTo(new Quaternion())).toBeLessThanOrEqual(
      Math.PI / 18
    );
    polar.drag.cancel();
    expect(polar.bone.quaternion.angleTo(new Quaternion())).toBeCloseTo(0);
    expect(polar.params.get('PB_IsGrabbed')).toBe(0);
  });
});

import { VRMSpringBoneJoint, VRMSpringBoneManager } from '@pixiv/three-vrm';
import { Object3D, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  attachAnimatedSprings,
  prepareSpringMotion,
} from '@/lib/avatar-lab/animated-springs';
import { sampleCurve } from '@/lib/unity-animator/curve';
import { clip, makeBundle } from '../unity-animator/fixtures';

describe('耳朵、尾巴动画与弹簧', () => {
  it('识别左右耳、兽耳和帽耳，保留动画曲线，排除同名片段和无关道具', () => {
    const ears = [
      'Head/Ear.L',
      'Head/Ear.R/Ear.R.001',
      'Head/KemoEar.L.001',
      'Head/Cap_Ear.R',
    ];
    const pose = clip('Ear', {
      curves: [
        ...ears,
        'Arm/ForeArm',
        'Hand/Bear_Keyholder',
        'Head/Ear.L/Tag',
      ].map((path) => ({
        path,
        ch: 'rot',
        mode: 'linear',
        t: [0, 0.5, 1],
        v: [0, 0, 0, 1, 0, 0, 0.6, 0.8, 0, 0, 0, 1],
      })),
    });
    const source = makeBundle({ clips: { pose } });
    const { paths, bundle } = prepareSpringMotion(source);
    expect([...paths]).toEqual(ears);
    expect(bundle).toBe(source);
  });
  it('Eku 式五键摇摆在换向处减速，跨过中点和循环边界时保留速度', () => {
    const path = 'Armature/Hips/Tail_Root/Tail';
    const swing = clip('Shake', {
      curves: [
        {
          path,
          ch: 'rot',
          mode: 'linear',
          t: [0, 0.25, 0.5, 0.766667, 1],
          v: [0, -0.3, 0.06, 0.4, 0].flatMap((z) => [
            0,
            0,
            z,
            Math.sqrt(1 - z * z),
          ]),
        },
      ],
    });
    const { bundle, paths } = prepareSpringMotion(
      makeBundle({ clips: { swing } })
    );
    expect(paths.has(path)).toBe(true);
    const curve = bundle.clips.swing.curves[0];
    expect(curve.mode).toBe('cubic');
    expect(curve.o?.[6]).toBe(0);
    expect(curve.o?.[14]).toBe(0);
    expect(curve.o?.[10]).toBeGreaterThan(0);
    expect(curve.o?.[2]).toBeLessThan(0);
    expect(curve.o?.[2]).toBe(curve.i?.[18]);
    for (const [i, t] of curve.t.entries()) {
      expect(sampleCurve(curve, t, [])[2]).toBeCloseTo(
        swing.curves[0].v[i * 4 + 2],
        6
      );
    }
  });

  it('非循环静态尾骨也参与物理跟随，保留原片段并排除非尾骨', () => {
    const pose = clip('Up', {
      duration: 0,
      loop: false,
      curves: ['Hips/Tail.003', 'Head/PonyTail'].map((path) => ({
        path,
        ch: 'rot',
        mode: 'linear',
        t: [0],
        v: [0, 0, 0, 1],
      })),
    });
    const source = makeBundle({ clips: { pose } });
    const { paths, bundle } = prepareSpringMotion(source);
    expect([...paths]).toEqual(['Hips/Tail.003']);
    expect(bundle).toBe(source);
  });

  it('闭合往复保留关键姿势和周期，换向减速且不改写原片段', () => {
    const swing = clip('swing', {
      curves: [
        {
          path: 'Hips/Tail.002',
          ch: 'rot',
          mode: 'linear',
          t: [0, 0.5, 1],
          v: [0, 0, 0, 1, 0, 0, -0.6, -0.8, 0, 0, 0, -1],
        },
      ],
    });
    const source = makeBundle({
      clips: { swing, once: { ...swing, loop: false } },
    });
    const { bundle, paths } = prepareSpringMotion(source);
    expect([...paths]).toEqual(['Hips/Tail.002']);
    expect(source.clips.swing.curves[0].mode).toBe('linear');
    expect(bundle.clips.once).toBe(source.clips.once);
    const curve = bundle.clips.swing.curves[0];
    const at = (time: number) =>
      new Quaternion().fromArray(sampleCurve(curve, time, []));
    expect(at(0).angleTo(at(1))).toBeCloseTo(0);
    expect(at(0.5).angleTo(new Quaternion(0, 0, 0.6, 0.8))).toBeCloseTo(0);
    expect(at(0.49).angleTo(at(0.5))).toBeLessThan(at(0.24).angleTo(at(0.25)));
  });

  it('保留回弹惯性，跟随动画目标收敛，卸载后恢复原始管理器', () => {
    const root = new Object3D();
    const bone = new Object3D();
    const tip = new Object3D();
    root.add(bone);
    bone.add(tip);
    tip.position.y = 0.07;
    const joint = new VRMSpringBoneJoint(bone, tip, {
      stiffness: 0.7,
      dragForce: 0.6,
    });
    const manager = new VRMSpringBoneManager();
    manager.addJoint(joint);
    root.updateMatrixWorld(true);
    manager.setInitState();
    const rig = attachAnimatedSprings(
      manager,
      { node: () => bone },
      new Set(['Tail.001'])
    )!;
    expect(manager.joints.has(joint)).toBe(false);
    const target = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.5);
    const tick = (pose: Quaternion) => {
      rig.beforeAnimation();
      bone.quaternion.copy(pose);
      rig.afterAnimation(1 / 60);
      return bone.quaternion.angleTo(pose);
    };
    tick(new Quaternion());
    const error = tick(target);
    expect(error).toBeGreaterThan(0);
    expect(error).toBeLessThan(0.5);
    for (let i = 0; i < 90; i++) tick(target);
    expect(tick(target)).toBeLessThan(0.001);
    rig.dispose();
    expect(manager.joints.has(joint)).toBe(true);
    expect(bone.quaternion.angleTo(new Quaternion())).toBeCloseTo(0);
  });
});

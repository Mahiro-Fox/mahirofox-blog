import { describe, expect, it } from 'vitest';
import {
  dropRigidSpringRoots,
  isRigidSpringRoot,
  type SpringJointLike,
} from '@/lib/avatar-lab/spring-rig';

type FakeJoint = SpringJointLike & {
  resets: number;
  settings: { stiffness?: number; gravityPower?: number };
};

function fakeJoint(stiffness?: number, gravityPower?: number): FakeJoint {
  const joint: FakeJoint = {
    settings: { stiffness, gravityPower },
    resets: 0,
    reset() {
      joint.resets += 1;
    },
  };
  return joint;
}

describe('spring-rig（刚性锚点）', () => {
  it('只有既无刚度又无重力才算假弹簧', () => {
    expect(isRigidSpringRoot({ stiffness: 0, gravityPower: 0 })).toBe(true);
    expect(isRigidSpringRoot({ stiffness: 0 })).toBe(true);
    // 缺省 stiffness = 1（VRM 默认值）
    expect(isRigidSpringRoot({})).toBe(false);
    expect(isRigidSpringRoot({ stiffness: 0, gravityPower: 0.04 })).toBe(false);
    expect(isRigidSpringRoot({ stiffness: 1.5, gravityPower: 0 })).toBe(false);
    expect(isRigidSpringRoot({ stiffness: -1, gravityPower: 0 })).toBe(true);
  });

  it('只摘掉刚性锚点并先 reset 回静止旋转，其余关节不动', () => {
    const anchor = fakeJoint(0, 0);
    const gravityOnly = fakeJoint(0, 0.04);
    const normal = fakeJoint(1.5, 0);
    const manager = {
      joints: new Set([anchor, gravityOnly, normal]),
      deleteJoint(joint: FakeJoint) {
        manager.joints.delete(joint);
      },
    };

    expect(dropRigidSpringRoots(manager)).toBe(1);
    expect(manager.joints.has(anchor)).toBe(false);
    expect(anchor.resets).toBe(1);
    expect(manager.joints.has(gravityOnly)).toBe(true);
    expect(manager.joints.has(normal)).toBe(true);
    expect(gravityOnly.resets).toBe(0);
    expect(dropRigidSpringRoots(manager)).toBe(0);
    expect(dropRigidSpringRoots(null)).toBe(0);
  });
});

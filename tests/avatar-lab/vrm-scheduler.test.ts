import {
  VRMSpringBoneJoint,
  VRMSpringBoneManager,
  type VRM,
} from '@pixiv/three-vrm';
import { Group, Mesh, Object3D } from 'three';
import {
  GLTFLoader,
  type GLTF,
} from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadLabInstance } from '@/lib/avatar-lab/vrm-instance';
import { createVrmScheduler } from '@/lib/avatar-lab/vrm-scheduler';
import { clip, makeBundle } from '../unity-animator/fixtures';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('VRM 帧调度', () => {
  it('表情先于口型，弹簧在姿势提交后执行，共享材质只推进一次', () => {
    const calls: string[] = [];
    const step = (name: string) => ({ update: () => calls.push(name) });
    const material = step('材质');
    const vrm = {
      humanoid: step('人形'),
      lookAt: step('视线'),
      expressionManager: step('表情'),
      nodeConstraintManager: step('节点约束'),
      springBoneManager: { joints: new Set(), ...step('弹簧') },
      materials: [material, material],
    } as unknown as VRM;
    const scheduler = createVrmScheduler(
      vrm,
      { node: () => null },
      new Set(),
      new Set()
    );
    scheduler.begin(0.016, false);
    calls.push('姿势和口型');
    scheduler.updateSkeleton(0.016);
    calls.push('VRC 约束');
    scheduler.finish(0.016);
    expect(calls).toEqual([
      '人形',
      '视线',
      '表情',
      '姿势和口型',
      '节点约束',
      '弹簧',
      'VRC 约束',
      '材质',
    ]);
  });

  it('动画写入时保留旋转，释放后重建积分点并恢复模拟', () => {
    const bone = new Object3D(),
      tip = new Object3D();
    new Group().add(bone);
    bone.add(tip);
    tip.position.y = 0.1;
    bone.updateWorldMatrix(true, true);
    const manager = new VRMSpringBoneManager();
    const joint = new VRMSpringBoneJoint(bone, tip, { stiffness: 0.6 });
    manager.addJoint(joint);
    manager.setInitState();
    const written = new Set<Object3D>();
    const vrm = {
      humanoid: { update: vi.fn() },
      springBoneManager: manager,
    } as unknown as VRM;
    const scheduler = createVrmScheduler(
      vrm,
      { node: () => bone },
      new Set(),
      written
    );
    scheduler.begin(0.016, false);
    bone.rotation.z = 0.7;
    bone.updateMatrix();
    written.add(bone);
    scheduler.updateSkeleton(0.016);
    expect(manager.joints.has(joint)).toBe(false);
    expect(bone.rotation.z).toBeCloseTo(0.7);
    const reset = vi.spyOn(joint, 'reset');
    scheduler.begin(0.016, false);
    scheduler.updateSkeleton(0.016);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(manager.joints.has(joint)).toBe(true);
    scheduler.dispose();
  });
});

describe('模型实例', () => {
  function mockModel() {
    vi.stubGlobal('fetch', async () => new Response(new ArrayBuffer(1)));
    const scene = new Group();
    const mesh = new Mesh();
    mesh.name = 'Hat';
    scene.add(mesh);
    const dispose = vi.spyOn(mesh.geometry, 'dispose');
    const gl = { scene, userData: {} } as GLTF;
    return { mesh, dispose, gl };
  }
  it('切回播放栈清除预览姿势，同 URL 重载互相独立，重复释放无副作用', async () => {
    const first = mockModel(),
      second = mockModel();
    vi.spyOn(GLTFLoader.prototype, 'parseAsync')
      .mockResolvedValueOnce(first.gl)
      .mockResolvedValueOnce(second.gl);
    const pose = clip('Hat', {
      curves: [
        { path: 'Hat', ch: 'rot', mode: 'linear', t: [0], v: [0, 0, 0.6, 0.8] },
      ],
    });
    const bundle = makeBundle({ clips: { pose } });
    const load = () =>
      loadLabInstance('/a.vrm', bundle, new AbortController().signal);
    const a = await load();
    a.updateClip(0.016, false, pose, 0);
    const b = await load();
    expect(first.mesh.quaternion.z).toBeCloseTo(0.6);
    expect(second.mesh.quaternion.z).toBe(0);
    a.updateStack(0.016, false);
    expect(first.mesh.quaternion.z).toBe(0);
    a.dispose();
    a.dispose();
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(second.dispose).not.toHaveBeenCalled();
    b.dispose();
  });
  it('解析期间被替换的实例直接释放', async () => {
    const { gl, dispose } = mockModel();
    const controller = new AbortController();
    vi.spyOn(GLTFLoader.prototype, 'parseAsync').mockImplementationOnce(
      async () => {
        controller.abort();
        return gl;
      }
    );
    await expect(
      loadLabInstance('/a.vrm', makeBundle({}), controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

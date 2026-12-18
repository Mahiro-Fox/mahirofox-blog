import { Object3D, PerspectiveCamera, Ray, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createBoneDrag } from '@/lib/model/bone-drag';
import {
  bindContacts,
  createContactProbe,
} from '@/lib/model/clickable-contacts';
import {
  createInteractionDebug,
  type DebugFrame,
} from '@/lib/model/interaction-debug';
import { createBinder } from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import { auditCompatibility } from '@/lib/unity-animator/diagnostics/compatibility';
import type { BundleInteractions } from '@/lib/unity-animator/interactions';
import { createParams } from '@/lib/unity-animator/params';
import { makeBundle } from '../unity-animator/fixtures';

type Contact = BundleInteractions['contacts'][number];
const receiver: Contact = {
  path: 'Receiver',
  root: '',
  active: true,
  enabled: true,
  parameter: 'Touch',
  radius: 1,
  height: 4,
  size: [2, 4, 2],
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  shapeType: 'Sphere',
  receiverType: 'Proximity',
  minVelocity: 0,
  localOnly: false,
  useFaceProximity: false,
  allowSelf: false,
  allowOthers: true,
  collisionTags: ['Hand'],
};
function ray(x = 0, y = 0) {
  return new Ray(new Vector3(x, y, 8), new Vector3(0, 0, -1));
}
function setup(contacts: Contact[], tag = '') {
  const root = new Object3D();
  const host = new Object3D();
  host.name = 'Receiver';
  root.add(host);
  const params = createParams(
    makeBundle({ params: [{ name: 'Touch', type: 'float', default: 0.2 }] })
  );
  const session = bindContacts(contacts, buildNodeIndex(root), params, tag, {});
  function frame(x = 0) {
    const hit = session.sample(ray(x));
    session.apply();
    return [hit, params.get('Touch')];
  }
  return { host, frame, params, session };
}
describe('鼠标接触', () => {
  it('交互诊断保留单帧命中，松手后显示实时底值，隐藏宿主不画线框', () => {
    vi.stubGlobal('window', new EventTarget());
    const { host, frame, session, params } = setup([
      { ...receiver, receiverType: 'OnEnter' },
    ]);
    const frames: DebugFrame[] = [];
    const drag = createBoneDrag(
      [],
      buildNodeIndex(host),
      new Map(),
      params,
      {}
    );
    const view = createInteractionDebug(
      new EventTarget() as HTMLCanvasElement,
      new PerspectiveCamera(),
      {
        contacts: true,
        bones: true,
        report: (next) => frames.push(next),
      },
      session,
      drag,
      params
    );
    try {
      frame();
      view.update(0);
      expect(frames[0].hits[0]).toMatchObject({
        active: true,
        values: { Touch: 1 },
      });
      expect(view.lines.geometry.drawRange.count).toBeGreaterThan(0);
      frame();
      view.update(16);
      expect(frames[1].last[0].values.Touch).toBe(1);
      expect(frames[1].current.Touch).toBe(0.2);
      host.visible = false;
      view.update(133);
      expect(view.lines.geometry.drawRange.count).toBe(0);
    } finally {
      view.dispose();
      vi.unstubAllGlobals();
    }
  });
  it('兼容性报告区分接收器缺失、歧义、参数和未模拟配置', () => {
    const bundle = makeBundle({});
    bundle.interactions = {
      physBones: [],
      contacts: [{ ...receiver, root: 'Missing', useFaceProximity: true }],
    };
    const index = buildNodeIndex(new Object3D());
    index.nodes.set('Receiver', new Object3D());
    index.duplicates.push('Receiver');
    const binder = createBinder(index, createBindingTable(bundle));
    const report = auditCompatibility(bundle, index, binder);
    expect(report.issues.map((i) => i.kind)).toEqual(
      expect.arrayContaining([
        'interactionMissing',
        'interactionAmbiguous',
        'interactionParam',
        'interactionUnsupported',
      ])
    );
    binder.dispose();
  });
  it('球体跟随根节点缩放和局部偏移，盒体和胶囊跟随旋转', () => {
    const probe = createContactProbe();
    const root = new Object3D();
    root.scale.setScalar(2);
    expect(
      probe(ray(3), root, { ...receiver, position: [1, 0, 0] })
    ).toBeCloseTo(0.5);
    root.rotation.z = Math.PI / 2;
    expect(
      probe(ray(3), root, { ...receiver, shapeType: 'Capsule' })
    ).toBeCloseTo(0.5);
    expect(probe(ray(3), root, { ...receiver, shapeType: 'Box' })).toBeCloseTo(
      0.25
    );
    expect(probe(ray(0, 3), root, { ...receiver, shapeType: 'Box' })).toBe(0);
  });
  it('同名参数按最大深度合并，移开或释放后恢复最新底值', () => {
    const { frame, params, session } = setup([
      receiver,
      { ...receiver, radius: 0.6 },
    ]);
    expect(frame(0.5)).toEqual([true, 0.5]);
    params.set('Touch', 0.3);
    expect(params.snapshot().Touch).toBe(0.5);
    expect(frame(2)).toEqual([false, 0.3]);
    frame();
    session.release();
    expect(params.get('Touch')).toBe(0.3);
  });
  it('OnEnter 每次进入只写一帧，Constant 持续到宿主关闭', () => {
    const enter = setup([{ ...receiver, receiverType: 'OnEnter' }]);
    expect(enter.frame()).toEqual([true, 1]);
    expect(enter.frame()).toEqual([true, 0.2]);
    enter.frame(2);
    expect(enter.frame()).toEqual([true, 1]);
    const hold = setup([{ ...receiver, receiverType: 'Constant' }]);
    hold.frame();
    expect(hold.frame(0.8)).toEqual([true, 1]);
    hold.host.visible = false;
    expect(hold.frame()).toEqual([false, 0.2]);
  });
  it('忽略不匹配的标签、权限、缺失路径及禁用组件', () => {
    expect(setup([receiver], 'Finger').frame()).toEqual([false, 0.2]);
    expect(setup([receiver], 'Hand').frame()).toEqual([true, 1]);
    for (const change of [
      { enabled: false },
      { allowOthers: false },
      { active: false },
      { root: 'Missing' },
      { parameter: 'Unknown' },
    ])
      expect(setup([{ ...receiver, ...change }]).frame()).toEqual([false, 0.2]);
  });
});

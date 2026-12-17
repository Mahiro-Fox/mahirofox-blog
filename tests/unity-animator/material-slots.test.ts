import { Group, Mesh, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { createAnimator } from '@/lib/unity-animator/animator';
import { createBinder, emptyStats } from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import { auditCompatibility } from '@/lib/unity-animator/diagnostics/compatibility';
import { clip, layer, makeBundle, state } from './fixtures';

function fixture() {
  const root = new Group();
  const coat = new Group();
  coat.name = 'Coat';
  const [a, b, c] = ['A', 'B', 'C'].map(
    (name) => new MeshStandardMaterial({ name })
  );
  const front = new Mesh(undefined, a);
  const back = new Mesh(undefined, [b, c]);
  coat.add(front, back);
  root.add(coat);
  const swap = clip('swap', {
    curves: [
      {
        ch: 'materialSlot',
        path: 'Coat',
        target: '1',
        mode: 'step',
        t: [0, 1, 2, 3],
        v: [0, 2, -1, 3],
      },
    ],
  });
  const bundle = makeBundle({ clips: { swap } });
  bundle.version = 13;
  bundle.materials = ['A', 'B', 'C', 'Missing'];
  bundle.defaults.renderer = { Coat: true };
  bundle.defaults.materialSlots = { Coat: [0, 1, 2] };
  const index = buildNodeIndex(root);
  const table = createBindingTable(bundle);
  const binder = createBinder(
    index,
    table,
    undefined,
    undefined,
    bundle.defaults.renderer,
    { names: bundle.materials, defaults: bundle.defaults.materialSlots }
  );
  return { a, b, c, front, back, swap, bundle, binder, index };
}

describe('材质引用', () => {
  it('只切换指定槽，空引用隐藏，找不到资源时回默认材质并报告', () => {
    const { a, b, c, front, back, swap, bundle, binder, index } = fixture();
    binder.applyClipAt(swap, 0.9);
    expect(back.material[0]).toBe(a);
    binder.applyClipAt(swap, 1);
    expect(back.material[0]).toBe(c);
    binder.applyClipAt(swap, 2);
    expect(back.material[0].visible).toBe(false);
    expect(back.material[1]).toBe(c);
    expect(front.material).toBe(a);
    expect(binder.applyClipAt(swap, 3).missingMaterial).toBe(1);
    expect(back.material[0]).toBe(b);
    expect(auditCompatibility(bundle, index, binder).issues).toMatchObject([
      { kind: 'resourceMissing', path: 'Coat', clip: 'swap' },
    ]);
    binder.applyClipAt(swap, 0);
    binder.resetBinding(0, emptyStats());
    expect(back.material[0]).toBe(b);
    binder.applyClipAt(swap, 1);
    binder.dispose();
    expect(back.material[0]).toBe(b);
  });

  it('混合树和层权重不会插值生成第三个材质引用', () => {
    const { a, b, c, back, bundle, index, swap } = fixture();
    bundle.params = [{ name: 'Mix', type: 'float', default: 0 }];
    bundle.clips = {
      left: clip('left', { curves: [{ ...swap.curves[0], t: [0], v: [0] }] }),
      right: clip('right', { curves: [{ ...swap.curves[0], t: [0], v: [2] }] }),
    };
    bundle.playables[0].layers = [
      layer('Coat', 'On', [
        state('On', {
          motion: {
            kind: 'tree',
            blendType: 'Simple1D',
            param: 'Mix',
            children: ['left', 'right'].map((key, i) => ({
              threshold: i,
              pos: [0, 0],
              speed: 1,
              motion: { kind: 'clip', clip: key },
            })),
          },
        }),
      ]),
    ];
    const binder = createBinder(
      index,
      createBindingTable(bundle),
      undefined,
      undefined,
      bundle.defaults.renderer,
      { names: bundle.materials!, defaults: bundle.defaults.materialSlots! }
    );
    const animator = createAnimator(bundle, binder);
    animator.update(0.01);
    expect(back.material[0]).toBe(a);
    animator.setParam('Mix', 0.5);
    animator.update(0.01);
    expect(back.material[0]).toBe(c);
    binder.applyResolved(0, [0], 0.4, emptyStats());
    expect(back.material[0]).toBe(b);
  });

  it('重名资源和槽号越界不误写其它网格', () => {
    const { index, bundle, back, b } = fixture();
    const binder = createBinder(
      index,
      createBindingTable(bundle),
      undefined,
      undefined,
      bundle.defaults.renderer,
      {
        names: bundle.materials!,
        defaults: bundle.defaults.materialSlots!,
        extra: [new MeshStandardMaterial({ name: 'A' })],
      }
    );
    expect(binder.materialIssue('Coat', '1', 0)).toBe('resourceAmbiguous');
    expect(binder.materialIssue('Coat', '3', 0)).toBe('slotMissing');
    binder.applyResolved(0, [0], 1, emptyStats());
    expect(back.material[0]).toBe(b);
  });
});

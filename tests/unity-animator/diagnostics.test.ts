import { Mesh, MeshStandardMaterial, Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { createBinder } from '@/lib/unity-animator/binder';
import { createBindingTable } from '@/lib/unity-animator/bindings';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import { auditAnimator } from '@/lib/unity-animator/diagnostics/audit';
import { auditCompatibility } from '@/lib/unity-animator/diagnostics/compatibility';
import {
  comparePose,
  poseCapture,
  replayCapture,
} from '@/lib/unity-animator/diagnostics/pose';
import { clip, layer, makeBundle, playable, state } from './fixtures';

function skeleton() {
  const root = new Object3D();
  const hand = new Object3D();
  hand.name = 'Hand';
  root.add(hand);
  return buildNodeIndex(root);
}

describe('兼容性诊断', () => {
  it('共享片段只检查一次，保留混合树和直接引用的层、状态及源控制器', () => {
    const index = skeleton();
    const mesh = new Mesh(undefined, new MeshStandardMaterial());
    mesh.morphTargetDictionary = { Fit: 0 };
    mesh.morphTargetInfluences = [0.25];
    index.nodes.set('Body', mesh);
    index.duplicates.push('Hand');
    const motion = { kind: 'clip' as const, clip: 'fit' };
    const bundle = makeBundle({
      clips: {
        fit: clip('fit', {
          curves: [
            {
              path: 'Body',
              ch: 'morph',
              target: 'Fit',
              mode: 'linear',
              t: [0],
              v: [1],
            },
            {
              path: 'Body',
              ch: 'morph',
              target: 'MissingFit',
              mode: 'linear',
              t: [0],
              v: [1],
            },
            {
              path: 'Body',
              ch: 'mat',
              target: '_Color',
              mode: 'linear',
              t: [0],
              v: [1, 1, 1, 1],
            },
            {
              path: 'Body',
              ch: 'mat',
              target: '_Unknown',
              mode: 'linear',
              t: [0],
              v: [1],
            },
            { path: 'Hand', ch: 'active', mode: 'step', t: [0], v: [1] },
            { path: 'Hat', ch: 'renderer', mode: 'step', t: [0], v: [1] },
            {
              path: '',
              ch: 'param',
              target: 'proxy',
              mode: 'linear',
              t: [0],
              v: [1],
            },
          ],
          unsupported: [
            {
              path: 'Body',
              component: 'SkinnedMeshRenderer',
              property: 'm_Materials.Array.data[0]',
              objectReference: true,
            },
          ],
        }),
      },
      layers: [
        layer(
          'Outfit',
          'Idle',
          [
            state('Idle', { motion }),
            state('Tree', {
              motion: {
                kind: 'tree',
                blendType: 'Simple1D',
                param: 'Fit',
                children: [{ threshold: 0, pos: [0, 0], speed: 1, motion }],
              },
            }),
          ],
          { controller: 'Merged', index: 4 }
        ),
      ],
    });
    const { issues } = auditCompatibility(
      bundle,
      index,
      createBinder(index, createBindingTable(bundle))
    );
    expect(issues.map((i) => i.kind)).toEqual([
      'morph',
      'mat',
      'ambiguous',
      'missing',
      'objectReference',
    ]);
    expect(issues[0].sources).toEqual([
      'fx / Merged / [4] Outfit / Outfit/Idle',
      'fx / Merged / [4] Outfit / Outfit/Tree',
    ]);
    expect(mesh.morphTargetInfluences).toEqual([0.25]);
  });

  it('核对主参数、非空轴及子页，菜单独有的声明和空轴可以保留', () => {
    const bundle = makeBundle({});
    bundle.menu = {
      root: 'm0',
      params: [{ name: 'x', default: 0, type: 'float' }],
      pages: [
        {
          id: 'm0',
          name: 'Menu',
          controls: [
            { name: 'Eye', type: 'TwoAxisPuppet', subParams: ['x', ''] },
            {
              name: 'Missing',
              type: 'RadialPuppet',
              param: 'Gate',
              subParams: ['Size'],
            },
            { name: 'Sub', type: 'SubMenu', page: 'm1' },
          ],
        },
      ],
    };
    const { issues } = auditCompatibility(bundle, skeleton(), {
      hasTarget: () => true,
      materialIssue: () => undefined,
    });
    expect(issues.map((i) => i.target)).toEqual(['Gate', 'Size', 'm1']);
  });
});

describe('控制器姿势对照', () => {
  it('四元数反号等价，缺失、歧义与无效值不计入已对照', () => {
    const index = skeleton();
    index.duplicates.push('Arm');
    index.nodes.set('Invalid', new Object3D());
    const report = comparePose(index, {
      Hand: [0, 0, 0, 0, 0, 0, -1],
      'Arm/Hand': [0, 0, 0, 0, 0, 0, 1],
      Missing: [0, 0, 0, 0, 0, 0, 1],
      Invalid: [0, 0, 0, 0, 0, 0, 0],
    });
    expect(report).toMatchObject({
      compared: 1,
      errors: [],
      missing: ['Missing'],
      ambiguous: ['Arm/Hand'],
      invalid: ['Invalid'],
    });
  });

  it('按帧累积采样，分别报告角度和毫米', () => {
    const bundle = makeBundle({
      playables: [
        playable('base', [
          layer('Base', 'Idle', [
            state('Idle', { motion: { kind: 'clip', clip: 'move' } }),
          ]),
        ]),
      ],
      clips: {
        move: clip('move', {
          loop: false,
          curves: [
            {
              path: 'Hand',
              ch: 'pos',
              mode: 'linear',
              t: [0, 1],
              v: [0, 0, 0, 1, 0, 0],
            },
          ],
        }),
      },
    });
    const point = {
      label: 'idle',
      frames: 30,
      inputs: {},
      layers: [
        {
          name: 'Base',
          stateHash: 1,
          normalized: 0,
          transition: false,
          clips: ['move'],
        },
      ],
    };
    const capture = poseCapture.parse({
      avatar: 'test',
      version: 1,
      stage: 'controller',
      unity: '2022',
      fps: 60,
      runs: [
        {
          playable: 'base',
          defaults: {},
          samples: [
            { ...point, bones: { Hand: [0.5, 0, 0, 0, 0, 0, 1] } },
            { ...point, bones: { Hand: [0.99, 0, 0, 0, 1, 0, 0] } },
          ],
        },
      ],
    });
    const [first, last] = replayCapture(bundle, capture, skeleton)[0].samples;
    expect(first.errors).toEqual([]);
    expect(last.frame).toBe(60);
    expect(last.errors[0].degrees).toBeCloseTo(180);
    expect(last.errors[0].millimeters).toBeCloseTo(10);
  });

  it('零长度循环片段不计入退出风险', () => {
    const states = ['idle', 'empty'].map((name) =>
      state(name, {
        motion: { kind: 'clip', clip: name },
        transitions: [
          {
            to: 'Base/idle',
            duration: 0,
            hasExitTime: true,
            exitTime: 1,
            conditions: [],
          },
        ],
      })
    );
    const bundle = makeBundle({
      layers: [layer('Base', 'idle', states)],
      clips: { idle: clip('idle'), empty: clip('empty', { duration: 0 }) },
    });
    expect(auditAnimator(bundle, skeleton()).loopExit).toEqual([
      'fx/Base/idle',
    ]);
  });
});

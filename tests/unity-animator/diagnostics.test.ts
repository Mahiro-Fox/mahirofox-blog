import { Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { buildNodeIndex } from '@/lib/unity-animator/bundle';
import { auditAnimator } from '@/lib/unity-animator/diagnostics/audit';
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

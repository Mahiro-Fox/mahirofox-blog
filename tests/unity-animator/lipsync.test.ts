import { describe, expect, it } from 'vitest';
import { visemeValues } from '@/lib/unity-animator/lipsync';

const VISEMES = [
  'vrc.v_sil',
  'vrc.v_pp',
  'vrc.v_ff',
  'vrc.v_aa',
  'vrc.v_ou',
];

describe('口型同步（Viseme → blendshape）', () => {
  it('只把当前档位置 1，其余置 0', () => {
    expect(visemeValues({ mode: 'VisemeBlendShape', visemes: VISEMES }, 3)).toEqual([
      { name: 'vrc.v_sil', value: 0 },
      { name: 'vrc.v_pp', value: 0 },
      { name: 'vrc.v_ff', value: 0 },
      { name: 'vrc.v_aa', value: 1 },
      { name: 'vrc.v_ou', value: 0 },
    ]);
  });

  it('Viseme = 0 是静音档', () => {
    const out = visemeValues({ mode: 'VisemeBlendShape', visemes: VISEMES }, 0);
    expect(out[0].value).toBe(1);
    expect(out.slice(1).every((item) => item.value === 0)).toBe(true);
  });

  it('超界值夹到两端，小数按四舍五入', () => {
    const pick = (value: number) =>
      visemeValues({ mode: 'VisemeBlendShape', visemes: VISEMES }, value).find(
        (item) => item.value === 1
      )?.name;
    expect(pick(99)).toBe('vrc.v_ou');
    expect(pick(-5)).toBe('vrc.v_sil');
    expect(pick(3.4)).toBe('vrc.v_aa');
    expect(pick(2.6)).toBe('vrc.v_aa');
  });

  it('跳过空名字的档位（SDK 里没配形状）', () => {
    const out = visemeValues(
      { mode: 'VisemeBlendShape', visemes: ['', 'vrc.v_aa'] },
      1
    );
    expect(out).toEqual([{ name: 'vrc.v_aa', value: 1 }]);
  });

  it('非 VisemeBlendShape 模式不写任何形状', () => {
    expect(visemeValues(undefined, 3)).toEqual([]);
    expect(visemeValues({ mode: 'None', visemes: VISEMES }, 3)).toEqual([]);
    expect(visemeValues({ mode: 'JawBone', visemes: VISEMES }, 3)).toEqual([]);
    expect(visemeValues({ mode: 'VisemeBlendShape', visemes: [] }, 3)).toEqual([]);
  });
});

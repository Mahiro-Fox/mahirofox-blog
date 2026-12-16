import { describe, expect, it } from 'vitest';
import {
  defaultOpenGroups,
  filterParams,
  groupParams,
  tokenizeParamName,
} from '@/lib/model/param-groups';
import type { BundleParam } from '@/lib/unity-animator/types';

const param = (
  name: string,
  type: BundleParam['type'] = 'bool'
): BundleParam => ({ name, type, default: 0 });

function byId(groups: ReturnType<typeof groupParams>) {
  return Object.fromEntries(
    groups.map((group) => [group.id, group.params.map((item) => item.name)])
  ) as Record<string, string[]>;
}

describe('tokenizeParamName', () => {
  it('拆下划线、点和 CamelCase', () => {
    expect(tokenizeParamName('CN_EMOTE_SELECT_L')).toEqual([
      'cn',
      'emote',
      'select',
      'l',
    ]);
    expect(tokenizeParamName('HairFlatBangs')).toEqual([
      'hair',
      'flat',
      'bangs',
    ]);
    expect(tokenizeParamName('eye.control')).toEqual(['eye', 'control']);
  });
});

describe('groupParams', () => {
  it('内置参数进固定组，不混进模型参数的词元组', () => {
    const groups = groupParams([
      param('GestureLeft', 'int'),
      param('GestureLeftWeight', 'float'),
      param('VRCEmote', 'int'),
      param('Voice', 'float'),
      param('Viseme', 'int'),
      param('Upright', 'float'),
      param('IsLocal'),
      param('GestureLock'),
    ]);
    const ids = byId(groups);
    // 组内 int 在前、float 在后，同类型按名字
    expect(ids['builtin:gesture']).toEqual([
      'GestureLeft',
      'VRCEmote',
      'GestureLeftWeight',
    ]);
    expect(ids['builtin:voice']).toEqual(['Viseme', 'Voice']);
    expect(ids['builtin:status']).toEqual(['IsLocal', 'Upright']);
    // GestureLock 不是内置名（模型自己的锁参数），落回类型组
    expect(ids['type:switch']).toEqual(['GestureLock']);
  });

  it('共享词元 ≥3 个就从类型组里独立出来', () => {
    const groups = groupParams([
      param('CN_EMOTE_OVERRIDE'),
      param('CN_EMOTE_LOCK'),
      param('CN_BLINK'),
      param('HAT_ENABLE'),
      param('SHOE_ENABLE'),
      param('BAG_ENABLE'),
      param('CAP'),
    ]);
    const ids = byId(groups);
    expect(ids['token:cn']).toEqual([
      'CN_BLINK',
      'CN_EMOTE_LOCK',
      'CN_EMOTE_OVERRIDE',
    ]);
    expect(ids['token:enable']).toEqual([
      'BAG_ENABLE',
      'HAT_ENABLE',
      'SHOE_ENABLE',
    ]);
    expect(ids['type:switch']).toEqual(['CAP']);
  });

  it('CamelCase 名字也能聚出来（换模型的泛化样本）', () => {
    const ids = byId(
      groupParams([
        param('AnimalEar', 'int'),
        param('EarControl', 'int'),
        param('Ear'),
        param('Sweater'),
      ])
    );
    expect(ids['token:ear']).toEqual(['Ear', 'AnimalEar', 'EarControl']);
    expect(ids['type:switch']).toEqual(['Sweater']);
  });

  it('被常用区 / 手势盘占用的参数不出现在分组里', () => {
    const params = [param('HAT_ENABLE'), param('SHOE_ENABLE'), param('CAP')];
    const ids = byId(groupParams(params, new Set(['HAT_ENABLE', 'CAP'])));
    expect(ids['type:switch']).toEqual(['SHOE_ENABLE']);
    expect(
      byId(groupParams([param('HAT_ENABLE')], new Set(['HAT_ENABLE'])))
    ).toEqual({});
  });

  it('组顺序：内置 → 词元（大的在前）→ 类型兜底；组内开关在前再 int、float', () => {
    const groups = groupParams([
      param('AMOUNT', 'float'),
      param('COUNTER', 'int'),
      param('SWITCH_ONLY'),
      param('GestureLeft', 'int'),
      param('CN_A'),
      param('CN_B'),
      param('CN_C'),
      param('SYNC_A'),
      param('SYNC_B'),
      param('SYNC_C'),
      param('SYNC_D'),
    ]);
    expect(groups.map((group) => group.id)).toEqual([
      'builtin:gesture',
      'token:sync',
      'token:cn',
      'type:switch',
      'type:int',
      'type:float',
    ]);
    expect(groups.at(-3)?.params.map((item) => item.name)).toEqual([
      'SWITCH_ONLY',
    ]);
  });
});

describe('defaultOpenGroups', () => {
  it('手势组 + 至多两个词元组默认展开', () => {
    const groups = groupParams([
      param('GestureLeft', 'int'),
      param('CN_A'),
      param('CN_B'),
      param('CN_C'),
      param('SYNC_A'),
      param('SYNC_B'),
      param('SYNC_C'),
      param('EM_A'),
      param('EM_B'),
      param('EM_C'),
    ]);
    const open = defaultOpenGroups(groups);
    expect(open.has('builtin:gesture')).toBe(true);
    expect([...open].filter((id) => id.startsWith('token:'))).toHaveLength(2);
    expect(open.size).toBe(3);
  });
});

describe('filterParams', () => {
  const params = [
    param('HAT_ENABLE'),
    param('SHOE_ENABLE'),
    param('BAG_ENABLE'),
    param('EYE_CONTROL', 'float'),
  ];
  const excluded = new Set(['HAT_ENABLE']);

  it('跨组过滤，被占用的命中项单独返回', () => {
    const groups = groupParams(params, excluded);
    const result = filterParams(groups, params, '_enable', excluded);
    expect(result.groups.flatMap((g) => g.params.map((p) => p.name))).toEqual([
      'BAG_ENABLE',
      'SHOE_ENABLE',
    ]);
    expect(result.excluded.map((p) => p.name)).toEqual(['HAT_ENABLE']);
  });

  it('空查询原样返回，不复制 excluded', () => {
    const groups = groupParams(params, excluded);
    const result = filterParams(groups, params, '   ', excluded);
    expect(result.groups).toEqual(groups);
    expect(result.excluded).toEqual([]);
  });
});

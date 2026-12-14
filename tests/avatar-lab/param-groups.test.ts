import { describe, expect, it } from 'vitest';
import {
  filterParams,
  groupParams,
  PINNED_PARAMS,
  QUICK_SWITCHES,
  QUICK_TUNERS,
} from '@/lib/avatar-lab/param-groups';
import type { BundleParam } from '@/lib/unity-animator/types';

const param = (
  name: string,
  type: BundleParam['type'] = 'bool'
): BundleParam => ({ name, type, default: 0 });

/** 覆盖 koharu 的每个前缀 + 几个边界名 */
const PARAMS: BundleParam[] = [
  param('GestureLeft', 'int'),
  param('GestureRight', 'int'),
  param('GestureLeftWeight', 'float'),
  param('VRCEmote', 'int'),
  param('AFK'),
  param('Voice', 'float'),
  param('CN_EMOTE_OVERRIDE'),
  param('CNST_TOUCH_NADENADE_POINT'),
  param('SYNC_CN_AFK_LOCOMOTION_ENABLE'),
  param('EM_EMOTE_SELECT_L', 'int'),
  param('EM_EMOTE_PATTERN', 'int'),
  param('BLUSH_TOTAL', 'float'),
  param('PALE_INTENSITY', 'float'),
  param('EYE_COLOR_CHANGE'),
  param('HAIR_COLOR_CHANGE'),
  param('SLEEVE_LENGTH', 'float'),
  param('WING_COLOR_CHANGE'),
  param('LOWTWIN_ENABLE'),
  param('IsLocal'),
  param('Upright', 'float'),
  param('TrackingType', 'int'),
  param('COLLIDER_SHIFT', 'float'),
  param('Dummy'),
  param('HAT_ENABLE'),
  param('SHOES_ENABLE'),
  param('BIKINI_ENABLE'),
  param('BAG_ENABLE'),
  param('GUN_ENABLE'),
  param('GUN_COVER_ENABLE'),
  param('EYE_CONTROL_VERTICAL', 'float'),
  param('EYE_CONTROL_HORIZONTAL', 'float'),
  param('EV_PLAY_INDICATOR_SOUND', 'trigger'),
];

function flatten(groups: ReturnType<typeof groupParams>): string[] {
  return groups.flatMap((group) => group.params.map((item) => item.name));
}

describe('groupParams', () => {
  it('每个参数恰好归入一个分组（被钉住的除外）', () => {
    const groups = groupParams(PARAMS);
    const names = flatten(groups);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBe(
      PARAMS.length -
        PARAMS.filter((item) => PINNED_PARAMS.has(item.name)).length
    );
    for (const pinned of [...QUICK_SWITCHES, ...QUICK_TUNERS, 'Voice']) {
      expect(names).not.toContain(pinned);
    }
  });

  it('按前缀归组', () => {
    const byId = Object.fromEntries(
      groupParams(PARAMS).map((group) => [
        group.id,
        group.params.map((p) => p.name),
      ])
    );
    expect(byId.gesture).toEqual(
      expect.arrayContaining(['VRCEmote', 'AFK', 'GestureLeftWeight'])
    );
    expect(byId.gesture).not.toContain('GestureLeft');
    expect(byId.cn).toEqual(
      expect.arrayContaining(['CN_EMOTE_OVERRIDE', 'CNST_TOUCH_NADENADE_POINT'])
    );
    expect(byId.sync).toContain('SYNC_CN_AFK_LOCOMOTION_ENABLE');
    expect(byId.em).toEqual(
      expect.arrayContaining(['EM_EMOTE_SELECT_L', 'EM_EMOTE_PATTERN'])
    );
    expect(byId.appearance).toEqual(
      expect.arrayContaining([
        'EYE_COLOR_CHANGE',
        'HAIR_COLOR_CHANGE',
        'PALE_INTENSITY',
        'SLEEVE_LENGTH',
        'WING_COLOR_CHANGE',
        'LOWTWIN_ENABLE',
      ])
    );
    // 常用滑杆被钉在常用区，不再进分组；同前缀的 INTENSITY 仍留在组里
    expect(byId.appearance).not.toContain('BLUSH_TOTAL');
    expect(byId.runtime).toEqual(
      expect.arrayContaining([
        'IsLocal',
        'Upright',
        'TrackingType',
        'COLLIDER_SHIFT',
        'Dummy',
      ])
    );
    expect(byId.other).toContain('EV_PLAY_INDICATOR_SOUND');
  });

  it('组内开关排前面，同类型按名字', () => {
    const gesture = groupParams(PARAMS).find((group) => group.id === 'gesture');
    expect(gesture?.params.map((p) => p.name)).toEqual([
      'AFK',
      'VRCEmote',
      'GestureLeftWeight',
    ]);
    const appearance = groupParams(PARAMS).find(
      (group) => group.id === 'appearance'
    );
    const types = appearance?.params.map((p) => p.type) ?? [];
    expect(types.indexOf('float')).toBeGreaterThan(types.lastIndexOf('bool'));
  });

  it('空参数不会产生空分组', () => {
    const groups = groupParams([param('HAT_ENABLE')]);
    expect(groups).toEqual([]);
  });
});

describe('filterParams', () => {
  it('按名字跨组过滤，并能搜到被钉住的常用参数', () => {
    const groups = groupParams(PARAMS);
    const result = filterParams(groups, PARAMS, 'EYE_');
    const names = flatten(result.groups);
    expect(names).toEqual(expect.arrayContaining(['EYE_COLOR_CHANGE']));
    expect(result.pinned.map((p) => p.name)).toEqual([
      'EYE_CONTROL_VERTICAL',
      'EYE_CONTROL_HORIZONTAL',
    ]);
  });

  it('空查询原样返回，不复制 pinned', () => {
    const groups = groupParams(PARAMS);
    const result = filterParams(groups, PARAMS, '   ');
    expect(result.groups).toEqual(groups);
    expect(result.pinned).toEqual([]);
  });
});

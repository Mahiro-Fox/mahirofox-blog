import type { BundleParam } from '@/lib/unity-animator/types';

/**
 * 参数面板分组。
 *
 * koharu 有 71 个参数：43 bool + 11 int + 16 float + 1 trigger。
 * 全平铺没法用，按「前缀 → 用途」分组；匹配顺序从上到下，第一个命中即归组。
 * 分组只决定展示位置，不影响运行时语义。
 */

export type ParamGroupId =
  | 'gesture'
  | 'cn'
  | 'sync'
  | 'em'
  | 'appearance'
  | 'runtime'
  | 'other';

export interface ParamGroupSpec {
  id: ParamGroupId;
  labelKey: string;
  test: (name: string) => boolean;
}

/** 运行时注入 / 由客户端提供的参数，单独一组，避免混进换装开关 */
const RUNTIME_NAMES = new Set([
  'IsLocal',
  'Upright',
  'Grounded',
  'Seated',
  'InStation',
  'TrackingType',
  'VelocityX',
  'VelocityY',
  'VelocityZ',
  'Blend',
  'COLLIDER_SHIFT',
  'Dummy',
]);

/** 外观 / 材质 / 表情强度类：blendShape 与材质颜色大多落在这里 */
const APPEARANCE =
  /^(BLUSH|PALE|EYE_|HAIR_|CLOTHES|SLEEVE|WING_|LOWTWIN|FACIAL_)/;

export const PARAM_GROUPS: ParamGroupSpec[] = [
  {
    id: 'gesture',
    labelKey: 'avatar-lab.params.group.gesture',
    // GestureLeft/Right、权重、emote 选择与 AFK 都靠手势/动作驱动
    test: (name) =>
      /^Gesture/.test(name) || name === 'VRCEmote' || name === 'AFK',
  },
  {
    id: 'cn',
    labelKey: 'avatar-lab.params.group.cn',
    test: (name) => /^(CN_|CNST_)/.test(name),
  },
  {
    id: 'sync',
    labelKey: 'avatar-lab.params.group.sync',
    test: (name) => /^SYNC_/.test(name),
  },
  {
    id: 'em',
    labelKey: 'avatar-lab.params.group.em',
    test: (name) => /^EM_/.test(name),
  },
  {
    id: 'appearance',
    labelKey: 'avatar-lab.params.group.appearance',
    test: (name) => APPEARANCE.test(name),
  },
  {
    id: 'runtime',
    labelKey: 'avatar-lab.params.group.runtime',
    test: (name) => RUNTIME_NAMES.has(name),
  },
  { id: 'other', labelKey: 'avatar-lab.params.group.other', test: () => true },
];

/** 常用换装开关：bool，一排放得下 */
export const QUICK_SWITCHES = [
  'HAT_ENABLE',
  'SHOES_ENABLE',
  'BIKINI_ENABLE',
  'BAG_ENABLE',
  'GUN_ENABLE',
  'GUN_COVER_ENABLE',
];

/** 常用滑杆：表情强度与视线，调参时最常动 */
export const QUICK_TUNERS = [
  'BLUSH_TOTAL',
  'PALE_TOTAL',
  'EYE_CONTROL_VERTICAL',
  'EYE_CONTROL_HORIZONTAL',
];

/**
 * 已经单独占了一块的参数（常用区 / 手势盘 / Voice）。
 * 分组列表里要剔除，否则同一个参数会出现两次。
 * `GestureLeft` / `GestureRight` 在手势盘上点，不需要再加一个 int 加减器。
 */
export const PINNED_PARAMS = new Set([
  ...QUICK_SWITCHES,
  ...QUICK_TUNERS,
  'Voice',
  'GestureLeft',
  'GestureRight',
]);

const TYPE_RANK: Record<BundleParam['type'], number> = {
  bool: 0,
  trigger: 0,
  int: 1,
  float: 2,
};

export interface ParamGroup {
  id: ParamGroupId;
  labelKey: string;
  params: BundleParam[];
}

/**
 * 把参数按前缀分组；组内开关（bool/trigger）排前面，再 int，再 float，同类型按名字。
 * 被 `exclude` 掉的参数（常用区 / Voice）不参与分组。
 */
export function groupParams(
  params: readonly BundleParam[],
  exclude: ReadonlySet<string> = PINNED_PARAMS
): ParamGroup[] {
  const buckets = new Map<ParamGroupId, BundleParam[]>(
    PARAM_GROUPS.map((group) => [group.id, []])
  );

  for (const param of params) {
    if (exclude.has(param.name)) continue;
    const group =
      PARAM_GROUPS.find((item) => item.test(param.name)) ??
      PARAM_GROUPS[PARAM_GROUPS.length - 1];
    buckets.get(group.id)?.push(param);
  }

  return PARAM_GROUPS.map((group) => ({
    id: group.id,
    labelKey: group.labelKey,
    params: (buckets.get(group.id) ?? []).sort((a, b) => {
      const rank = TYPE_RANK[a.type] - TYPE_RANK[b.type];
      return rank !== 0 ? rank : a.name.localeCompare(b.name);
    }),
  })).filter((group) => group.params.length > 0);
}

/** 搜索：跨全部分组按名字子串过滤（包含被钉住的常用参数） */
export function filterParams(
  groups: readonly ParamGroup[],
  all: readonly BundleParam[],
  query: string
): { groups: ParamGroup[]; pinned: BundleParam[] } {
  const q = query.trim().toLowerCase();
  if (!q) return { groups: [...groups], pinned: [] };

  const match = (param: BundleParam) => param.name.toLowerCase().includes(q);
  return {
    groups: groups
      .map((group) => ({
        ...group,
        params: group.params.filter(match),
      }))
      .filter((group) => group.params.length > 0),
    pinned: all.filter(
      (param) => PINNED_PARAMS.has(param.name) && match(param)
    ),
  };
}

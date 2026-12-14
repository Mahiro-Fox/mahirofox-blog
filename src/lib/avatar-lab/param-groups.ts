import { builtinGroupOf, type BuiltinGroup } from '@/lib/avatar-lab/param-roles';
import type { BundleParam } from '@/lib/unity-animator/types';

/**
 * 参数面板分组。**不认任何模型私有的前缀表**：
 *
 * 1. 内置参数（VRChat 协议级的 30 来个名字）按手势 / 语音口型 / 运行时状态固定成组；
 * 2. 其余参数按「名字里共享的词元」聚类：同一个词元被 ≥3 个参数用到就单独成组
 *    （`CN_*` / `*_ENABLE` / `Ear*` / `*Contact*` 都能自己聚出来）；
 * 3. 还没归组的按类型兜底：开关（bool/trigger）/ 整数 / 滑杆（float）。
 *
 * 分组只决定展示位置，不影响运行时语义；换模型不需要改这里。
 */

export interface ParamGroup {
  /** `builtin:<组>` / `token:<词元>` / `type:<类型组>` */
  id: string;
  /** 兜底标签：词元大写（固定分组用 labelKey 走 i18n） */
  label: string;
  labelKey?: string;
  params: BundleParam[];
}

const BUILTIN_ORDER: BuiltinGroup[] = ['gesture', 'voice', 'status'];

const BUILTIN_LABEL: Record<BuiltinGroup, string> = {
  gesture: 'avatar-lab.params.group.gesture',
  voice: 'avatar-lab.params.group.voice',
  status: 'avatar-lab.params.group.runtime',
};

/** 至少这么多个参数共享同一词元，才值得单独成组 */
const CLUSTER_MIN = 3;

const TYPE_GROUPS = [
  {
    id: 'type:switch',
    labelKey: 'avatar-lab.params.group.switch',
    types: ['bool', 'trigger'] as const,
  },
  { id: 'type:int', labelKey: 'avatar-lab.params.group.int', types: ['int'] as const },
  {
    id: 'type:float',
    labelKey: 'avatar-lab.params.group.float',
    types: ['float'] as const,
  },
];

const TYPE_RANK: Record<BundleParam['type'], number> = {
  bool: 0,
  trigger: 0,
  int: 1,
  float: 2,
};

/**
 * 名字 → 词元：拆开下划线、点、空格，也拆 CamelCase。
 * `CN_EMOTE_SELECT_L` → [cn, emote, select, l]；`HairFlatBangs` → [hair, flat, bangs]。
 */
export function tokenizeParamName(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
}

/** 参数归到哪个词元组：取出现次数最多的合格词元（并列取名字里靠前的） */
function clusterOf(
  name: string,
  frequency: ReadonlyMap<string, number>
): string | null {
  let best: string | null = null;
  let bestCount = 0;
  for (const token of tokenizeParamName(name)) {
    const count = frequency.get(token) ?? 0;
    if (count < CLUSTER_MIN) continue;
    if (count > bestCount) {
      best = token;
      bestCount = count;
    }
  }
  return best;
}

function compareParams(a: BundleParam, b: BundleParam): number {
  const rank = TYPE_RANK[a.type] - TYPE_RANK[b.type];
  return rank !== 0 ? rank : a.name.localeCompare(b.name);
}

/**
 * 把参数分组；`exclude` 里的参数（常用区 / 手势盘已经占用的）不参与分组。
 * 组顺序：内置三组 → 词元组（大的在前）→ 类型兜底组；组内开关在前，再 int、float。
 */
export function groupParams(
  params: readonly BundleParam[],
  exclude: ReadonlySet<string> = new Set()
): ParamGroup[] {
  const visible = params.filter((param) => !exclude.has(param.name));

  const builtin = new Map<BuiltinGroup, BundleParam[]>();
  const rest: BundleParam[] = [];
  for (const param of visible) {
    const group = builtinGroupOf(param.name);
    if (group) {
      const list = builtin.get(group);
      if (list) list.push(param);
      else builtin.set(group, [param]);
    } else {
      rest.push(param);
    }
  }

  // 词元只在「非内置参数」里统计：内置名不该把模型参数拽进协议组
  const frequency = new Map<string, number>();
  for (const param of rest) {
    for (const token of new Set(tokenizeParamName(param.name))) {
      frequency.set(token, (frequency.get(token) ?? 0) + 1);
    }
  }

  const clusters = new Map<string, BundleParam[]>();
  const fallback = new Map<string, BundleParam[]>();
  for (const param of rest) {
    const token = clusterOf(param.name, frequency);
    if (token) {
      const key = `token:${token}`;
      const list = clusters.get(key);
      if (list) list.push(param);
      else clusters.set(key, [param]);
      continue;
    }
    const typeGroup = TYPE_GROUPS.find((group) =>
      (group.types as readonly string[]).includes(param.type)
    );
    const key = typeGroup?.id ?? 'type:switch';
    const list = fallback.get(key);
    if (list) list.push(param);
    else fallback.set(key, [param]);
  }

  const groups: ParamGroup[] = [];
  for (const group of BUILTIN_ORDER) {
    const list = builtin.get(group);
    if (!list?.length) continue;
    groups.push({
      id: `builtin:${group}`,
      label: group.toUpperCase(),
      labelKey: BUILTIN_LABEL[group],
      params: [...list].sort(compareParams),
    });
  }

  for (const [id, list] of [...clusters.entries()].sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])
  )) {
    groups.push({
      id,
      label: id.slice('token:'.length).toUpperCase(),
      params: [...list].sort(compareParams),
    });
  }

  for (const group of TYPE_GROUPS) {
    const list = fallback.get(group.id);
    if (!list?.length) continue;
    groups.push({
      id: group.id,
      label: group.labelKey.split('.').pop() ?? group.id,
      labelKey: group.labelKey,
      params: [...list].sort(compareParams),
    });
  }

  return groups;
}

export interface FilteredParams {
  groups: ParamGroup[];
  /** 被常用区 / 手势盘占用的命中项，搜索时单独列出来 */
  excluded: BundleParam[];
}

/** 搜索：跨全部分组按名字子串过滤，顺带给出被占用的命中项 */
export function filterParams(
  groups: readonly ParamGroup[],
  all: readonly BundleParam[],
  query: string,
  exclude: ReadonlySet<string> = new Set()
): FilteredParams {
  const q = query.trim().toLowerCase();
  if (!q) return { groups: [...groups], excluded: [] };

  const match = (param: BundleParam) => param.name.toLowerCase().includes(q);
  return {
    groups: groups
      .map((group) => ({ ...group, params: group.params.filter(match) }))
      .filter((group) => group.params.length > 0),
    excluded: all.filter((param) => exclude.has(param.name) && match(param)),
  };
}

/** 默认展开哪些组：手势组 + 前两个词元组，其余折叠 */
export function defaultOpenGroups(groups: readonly ParamGroup[]): Set<string> {
  const open = new Set<string>();
  const gesture = groups.find((group) => group.id === 'builtin:gesture');
  if (gesture) open.add(gesture.id);
  for (const group of groups) {
    if (open.size >= 3) break;
    if (group.id.startsWith('token:')) open.add(group.id);
  }
  return open;
}

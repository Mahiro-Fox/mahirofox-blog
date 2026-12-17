/**
 * Animator 参数表。
 *
 * 数值一律用 number 存取：bool 用 0/1，int 用取整后的值，trigger 用 0/1 且
 * 被某条转移消费后立刻复位（Unity 语义：触发器在转移被采纳时清掉）。
 */

import type { AvatarBundle, BundleParam, ParamType } from './types';

export interface ParamStore {
  get(name: string): number;
  set(name: string, value: number): void;
  add(name: string, delta: number): void;
  toggle(name: string): void;
  /** trigger 专用；非 trigger 参数调用无效果 */
  consumeTrigger(name: string): void;
  typeOf(name: string): ParamType | undefined;
  names(): string[];
  reset(): void;
  snapshot(): Record<string, number>;
}

export function initialValue(type: ParamType, value: number): number {
  if (type === 'bool' || type === 'trigger') return value ? 1 : 0;
  if (type === 'int') return Math.round(value);
  return value;
}

/** NDMF 可能将 bool/int 提升成 float。保留控制器类型，按表达式声明解释菜单初值。 */
export function avatarParams(bundle: AvatarBundle): BundleParam[] {
  const params = new Map(bundle.params.map((p) => [p.name, p]));
  for (const p of bundle.menu?.params ?? bundle.expressionParams ?? []) {
    if (!p.name) continue;
    const declared = params.get(p.name);
    if (declared?.type === 'trigger') continue;
    params.set(p.name, {
      name: p.name,
      type: declared?.type ?? p.type,
      default: initialValue(p.type, p.default),
    });
  }
  return [...params.values()];
}

export function createParams(bundle: AvatarBundle): ParamStore {
  const types = new Map<string, ParamType>();
  const values = new Map<string, number>();
  const defaults = new Map<string, number>();

  for (const param of bundle.params) {
    types.set(param.name, param.type);
    const value = initialValue(param.type, param.default);
    values.set(param.name, value);
    defaults.set(param.name, value);
  }

  function set(name: string, value: number) {
    const type = types.get(name);
    if (type === 'bool') values.set(name, value ? 1 : 0);
    else if (type === 'trigger') values.set(name, value ? 1 : 0);
    else if (type === 'int') values.set(name, Math.round(value));
    else values.set(name, value);
  }

  return {
    get(name) {
      return values.get(name) ?? 0;
    },
    set,
    add(name, delta) {
      set(name, (values.get(name) ?? 0) + delta);
    },
    toggle(name) {
      set(name, (values.get(name) ?? 0) > 0 ? 0 : 1);
    },
    consumeTrigger(name) {
      if (types.get(name) === 'trigger') values.set(name, 0);
    },
    typeOf(name) {
      return types.get(name);
    },
    names() {
      return [...types.keys()];
    },
    reset() {
      for (const [name, value] of defaults) values.set(name, value);
    },
    snapshot() {
      return Object.fromEntries(values);
    },
  };
}

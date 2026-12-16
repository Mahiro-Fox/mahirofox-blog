import type { BundleParam } from '@/lib/unity-animator/types';

/**
 * 常用区（换装开关 / 滑杆）的用户自选，按头像名存 localStorage。
 * 没有自定义过时用 `suggestQuickParams()` 的推断结果；一旦用户 pin/unpin 过，
 * 就完全按用户的来（推断结果不再参与，避免「删不掉」）。
 *
 * key 用头像名而不是 bundle sha1：重新导出后 sha1 会变，用户的自选不该丢。
 */

const KEY_PREFIX = 'mahiro:model:quick:';

export interface PinStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): PinStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function quickPinsKey(avatar: string): string {
  return `${KEY_PREFIX}${avatar}`;
}

/** 读用户自选；没写过 / 读坏了返回 null（= 用推断结果） */
export function readQuickPins(
  avatar: string,
  storage: PinStorage | null = defaultStorage()
): string[] | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(quickPinsKey(avatar));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return null;
  }
}

export function writeQuickPins(
  avatar: string,
  names: readonly string[],
  storage: PinStorage | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(quickPinsKey(avatar), JSON.stringify(names));
  } catch {
    // 隐私模式 / 配额满：常用区退回推断结果，不影响使用
  }
}

/**
 * 过滤用户自选：只留 bundle 里存在、且能放进常用区的参数（bool 当开关，int/float 当滑杆），
 * 顺序按参数表，重复名字去掉。bundle 换版本后旧名字自动失效。
 */
export function sanitizeQuickPins(
  names: readonly unknown[],
  params: readonly BundleParam[]
): string[] {
  const index = new Map(params.map((param) => [param.name, param]));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    if (typeof name !== 'string' || seen.has(name)) continue;
    const param = index.get(name);
    if (!param) continue;
    if (
      param.type === 'bool' ||
      param.type === 'int' ||
      param.type === 'float'
    ) {
      seen.add(name);
      out.push(name);
    }
  }
  // 按参数表顺序排，跟面板里的阅读顺序一致
  const order = new Map(params.map((param, i) => [param.name, i]));
  return out.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}

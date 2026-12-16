/**
 * VRChat 功能轮盘（Expressions Menu）的运行时映射。
 *
 * 菜单在 Unity 里只是「一页 8 个格子，格子要么换页、要么写参数」，所以这里不需要
 * 任何模型私有知识：读 `bundle.menu`，把控件翻译成「写哪个参数、写多少」。
 *
 * 三条实测语义（eku 的 15 页 / 70 个控件）：
 * - **Toggle 不是翻转**，是「等于目标值就归零」：`FC` 这种整数参数用同一页的 8 个开关
 *   切换表情，`Skill` 用 6 个开关选技能，翻转语义会让它们互相打架；
 * - **Button 写死值**（表情页的 `Unlock` 就是把 `FC` 写回 0），trigger 参数才写 1；
 * - **径向滑杆 / 摇杆写的是 `subParams`**，`param` 是空的（VRChat 里这两个字段互斥）。
 */

import type {
  AvatarBundle,
  BundleMenu,
  MenuControl,
  MenuPage,
  MenuParam,
  ParamType,
} from '@/lib/unity-animator/types';

export interface MenuIndex {
  menu: BundleMenu;
  pages: Map<string, MenuPage>;
  /** 根页；`root` 指向不存在的页时为 null（数据坏了也不该白屏） */
  root: MenuPage | null;
  params: Map<string, MenuParam>;
}

export interface ParamWrite {
  name: string;
  value: number;
}

/**
 * VRChat 功能轮盘的分区规则：
 * - 最顶上固定是「返回」；
 * - 其余选项与返回**等分圆周**（2 个选项 → 3 等分，4 个选项 → 5 等分）；
 * - 一页最多 8 个选项（连同返回共 9 等分），多出来的只能去参数面板。
 */
export const WHEEL_MAX_OPTIONS = 8;

export interface WheelLayout {
  /** 总扇区数（含返回），1–9 */
  slots: number;
  /** 每个扇区的角度（度） */
  step: number;
  /** 这一页实际显示的选项数 */
  shown: number;
  /** 超出 9 等分上限的选项数 */
  overflow: number;
}

export function wheelLayout(optionCount: number): WheelLayout {
  const total = Math.max(0, Math.floor(optionCount));
  const shown = Math.min(total, WHEEL_MAX_OPTIONS);
  const slots = shown + 1;
  return { slots, step: 360 / slots, shown, overflow: total - shown };
}

/**
 * 指针角度（度，0 = 右、-90 = 正上）落在哪个扇区。
 * 扇区 0 是「返回」，居中于正上方；其余顺时针排布。
 */
export function wheelSlotAt(
  angleDeg: number,
  step: number,
  slots: number
): number | null {
  if (!(step > 0) || slots <= 0) return null;
  const relative = angleDeg + 90 + step / 2;
  const norm = ((relative % 360) + 360) % 360;
  const slot = Math.floor(norm / step);
  if (slot < 0 || slot >= slots) return null;
  return slot;
}

/** 头像高度（米）：VRChat 缩放范围的合理近似，默认值由模型实测身高决定 */
export const HEIGHT_MIN = 0.6;
export const HEIGHT_MAX = 2.4;

export function clampHeight(height: number): number {
  return Math.min(HEIGHT_MAX, Math.max(HEIGHT_MIN, height));
}

/** 高度（米）→ 径向滑杆 0–1 */
export function heightToUnit(height: number): number {
  const unit = (height - HEIGHT_MIN) / (HEIGHT_MAX - HEIGHT_MIN);
  return Math.min(1, Math.max(0, Number.isFinite(unit) ? unit : 0));
}

/** 径向滑杆 0–1 → 高度（米） */
export function unitToHeight(unit: number): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(unit) ? unit : 0));
  return HEIGHT_MIN + clamped * (HEIGHT_MAX - HEIGHT_MIN);
}

export function indexMenu(bundle: AvatarBundle): MenuIndex | null {
  const menu = bundle.menu;
  if (!menu || menu.pages.length === 0) return null;
  const pages = new Map<string, MenuPage>();
  for (const page of menu.pages) pages.set(page.id, page);
  const params = new Map<string, MenuParam>();
  for (const param of menu.params ?? []) params.set(param.name, param);
  return { menu, pages, root: pages.get(menu.root) ?? null, params };
}

/** 参数类型：动画控制器里声明过就用它，否则用菜单自己声明的（`Skill` 这种只在菜单里） */
export function menuParamType(
  index: MenuIndex | null,
  bundle: AvatarBundle,
  name: string
): ParamType {
  const declared = bundle.params.find((param) => param.name === name);
  if (declared) return declared.type;
  return index?.params.get(name)?.type ?? 'float';
}

/**
 * 菜单参数的初始值。
 *
 * 动画控制器里没有的参数（菜单独有）也要有值，否则开关永远显示「未选中」；
 * 已有参数一律以 bundle 的默认值为准（两边不一致时控制器才是真相）。
 */
export function menuDefaults(
  index: MenuIndex | null,
  bundle: AvatarBundle
): Record<string, number> {
  const values: Record<string, number> = {};
  if (!index) return values;
  const known = new Set(bundle.params.map((param) => param.name));
  for (const param of index.params.values()) {
    if (known.has(param.name)) continue;
    values[param.name] =
      param.type === 'float' ? param.default : Math.round(param.default);
  }
  return values;
}

/** 开关的落点：等于目标值就回 0，否则写目标值 */
export function toggleTarget(
  current: number,
  value: number,
  type: ParamType
): number {
  if (type === 'bool' || type === 'trigger')
    return current > 0.5 ? 0 : value || 1;
  if (type === 'int')
    return Math.round(current) === Math.round(value) ? 0 : value;
  return Math.abs(current - value) < 1e-4 ? 0 : value;
}

export function controlWrites(
  control: MenuControl,
  current: number,
  type: ParamType
): ParamWrite[] {
  if (!control.param) return [];
  const value = control.value ?? 1;
  if (control.type === 'Button')
    return [{ name: control.param, value: type === 'trigger' ? 1 : value }];
  if (control.type === 'Toggle')
    return [{ name: control.param, value: toggleTarget(current, value, type) }];
  return [];
}

/** 径向滑杆：`subParams[0]` 拿 0–1；拖到哪算哪（不做回弹） */
export function radialWrites(control: MenuControl, unit: number): ParamWrite[] {
  const name = control.subParams?.[0];
  if (!name) return [];
  return [{ name, value: Math.min(1, Math.max(0, unit)) }];
}

/**
 * 摇杆：两轴写两个参数（x / y 都是 −1–1），四轴写「指向哪个方向就哪个为 1」。
 * 整数参数在 VRChat 里也是 −1/0/1，所以顺手取整。
 */
export function axisWrites(
  control: MenuControl,
  x: number,
  y: number,
  typeOf: (name: string) => ParamType
): ParamWrite[] {
  const names = control.subParams ?? [];
  if (names.length === 0) return [];
  const put = (name: string | undefined, value: number): ParamWrite[] =>
    name
      ? [{ name, value: typeOf(name) === 'int' ? Math.round(value) : value }]
      : [];

  if (control.type === 'TwoAxisPuppet')
    return [...put(names[0], x), ...put(names[1], y)];

  // 四轴顺序按 SDK：上 / 右 / 下 / 左
  const dirs: [number, number][] = [
    [0, 1],
    [1, 0],
    [0, -1],
    [-1, 0],
  ];
  let best = -1;
  let bestDot = 0;
  dirs.forEach(([dx, dy], i) => {
    const dot = x * dx + y * dy;
    if (dot > bestDot) {
      bestDot = dot;
      best = i;
    }
  });
  return names
    .slice(0, 4)
    .flatMap((name, i) => put(name, i === best ? 1 : 0));
}

/** 参数在菜单里的当前进度（径向滑杆画填充用） */
export function radialFill(current: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(current) ? current : 0));
}

/** 控件当前是否「选中」（开关：值等于目标值且不为 0） */
export function isControlOn(
  control: MenuControl,
  current: number
): boolean {
  if (control.type !== 'Toggle') return false;
  const value = control.value ?? 1;
  if (Math.abs(value) < 1e-6) return Math.abs(current) < 1e-6;
  return Math.abs(current - value) < 1e-4;
}

/**
 * 文字 + emoji：图标按约定不导出，这里按名字挑一个能看懂的脸。
 * 命中不了就给类型符号（`▸` 换页 / `○` 开关 / `●` 按钮 / `◐` 滑杆），
 * 保证任何模型、任何语言的名字都有东西显示。
 */
const GLYPHS: [RegExp, string][] = [
  [/unlock|解锁/i, '🔓'],
  [/contact|接触/i, '🤝'],
  [/emission|发光|backlit|背光/i, '💡'],
  [/eye|眼/i, '👀'],
  [/ear|耳/i, '🐰'],
  [/tail|尾/i, '🐈'],
  [/bang|hair|发|鬓/i, '💇'],
  [/ribbon|band|丝带|发圈|pin/i, '🎀'],
  [/sock|袜|spats/i, '🧦'],
  [/shoe|pump|鞋/i, '👠'],
  [/nail|指甲/i, '💅'],
  [/jacket|夹克/i, '🧥'],
  [/sweater|毛衣/i, '🧥'],
  [/skirt|裙/i, '👗'],
  [/breast|胸/i, '🎀'],
  [/thigh|腿/i, '🦵'],
  [/face|表情/i, '😊'],
  [/angry|怒/i, '😠'],
  [/cry|哭/i, '😢'],
  [/smile|笑|joy|喜/i, '😄'],
  [/wink|眨/i, '😉'],
  [/shock|惊/i, '😲'],
  [/chill|relax|放松/i, '😌'],
  [/confus|puzzl|疑惑/i, '😕'],
  [/depress|沮丧/i, '😔'],
  [/excited|兴奋/i, '😆'],
  [/curious|好奇/i, '🤔'],
  [/satisf|satist|满足/i, '😊'],
  [/blank|无/i, '😐'],
  [/skill|技能/i, '✨'],
  [/fire|火/i, '🔥'],
  [/stella/i, '⭐'],
  [/spot ?light|光/i, '🔦'],
  [/camera|相机/i, '📷'],
  [/home|家/i, '🏠'],
  [/takt|指挥/i, '🎼'],
  [/gesture|手势/i, '✋'],
  [/lock|锁/i, '🔒'],
  [/body|身体/i, '🧍'],
  [/costume|服装/i, '👗'],
  [/advanced|高级|设置/i, '⚙️'],
  [/page|页/i, '📄'],
  [/off|关/i, '🚫'],
  [/on|开/i, '✅'],
];

const TYPE_GLYPH: Record<string, string> = {
  SubMenu: '▸',
  Toggle: '○',
  Button: '●',
  RadialPuppet: '◐',
  TwoAxisPuppet: '✥',
  FourAxisPuppet: '✛',
};

export function menuGlyph(control: MenuControl): string {
  for (const [pattern, glyph] of GLYPHS)
    if (pattern.test(control.name)) return glyph;
  return TYPE_GLYPH[control.type] ?? '•';
}

'use client';

/**
 * 功能轮盘：把 VRChat 的 Expressions Menu 画成环形菜单。
 *
 * 布局按 VRChat 实机：
 * - 最顶上固定是「返回」，其余选项与返回**等分圆周**（2 个选项 → 3 等分，4 个 → 5 等分），
 *   一页最多 8 个选项（连返回共 9 等分）；
 * - 根页第一个选项是内置的「基础选项」（Quick Actions），里面是
 *   提供模型重置、交互模式和高度调整；
 * - 鼠标是指针处跟随的圆圈，指到哪个扇区就高亮哪个，点击触发。
 *
 * 名字与层级来自 `bundle.menu`（作者画的），内置动作文案来自 locale；
 * 图标按约定不导出，用文字 + emoji。参数写入统一交给壳层的 `onWrite`，
 * 所以和右侧参数面板永远同一个真相。
 *
 * 外壳两种形态：
 * - `docked`：贴在画布右下角、入口按钮正上方展开，无遮罩、扇区半透明，不挡模型；
 *   点轮盘外 / Esc 关闭，适合够宽够高的画布；
 * - `modal`：窄屏兜底，居中弹窗 + 遮罩（原行为）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useT } from '@/i18n/dictionary-provider';
import type { InteractionMode } from '@/lib/model/interaction-input';
import {
  axisWrites,
  canGrab,
  controlWrites,
  heightToUnit,
  isControlOn,
  menuGlyph,
  menuParamType,
  radialFill,
  radialWrites,
  unitToHeight,
  WHEEL_MAX_OPTIONS,
  wheelLayout,
  wheelSlotAt,
  type MenuIndex,
  type ParamWrite,
} from '@/lib/model/menu';
import type { AvatarBundle, MenuControl } from '@/lib/unity-animator/types';

const SIZE = 520;
const CX = SIZE / 2;
const OUTER = 238;
const INNER = 112;
/** 模型身高还没测出来时，高度进度弧的兜底（米） */
const HEIGHT_FALLBACK_METERS = 1.5;

/** 内置「基础选项」页的保留 id（不会与 bundle 的页 id 冲突） */
const QUICK_PAGE_ID = '__quick__';
const INTERACTION_PAGE_ID = '__interaction__';

type WheelSlot =
  | { kind: 'back' }
  | { kind: 'more' }
  | { kind: 'quick' }
  | { kind: 'control'; control: MenuControl }
  | { kind: 'height' }
  | { kind: 'resetAvatar' }
  | { kind: 'resetHeight' }
  | { kind: 'interaction' }
  | { kind: 'drag' }
  | { kind: 'contacts' }
  | { kind: 'tag' };

function polar(radius: number, degrees: number): [number, number] {
  const rad = (degrees * Math.PI) / 180;
  return [CX + radius * Math.cos(rad), CX + radius * Math.sin(rad)];
}

function sectorPath(from: number, to: number): string {
  const [x0, y0] = polar(OUTER, from);
  const [x1, y1] = polar(OUTER, to);
  const [x2, y2] = polar(INNER, to);
  const [x3, y3] = polar(INNER, from);
  return [
    `M ${x0} ${y0}`,
    `A ${OUTER} ${OUTER} 0 0 1 ${x1} ${y1}`,
    `L ${x2} ${y2}`,
    `A ${INNER} ${INNER} 0 0 0 ${x3} ${y3}`,
    'Z',
  ].join(' ');
}

/** 扇区内的进度弧（径向滑杆 / 头像高度用）：从扇区起点画到 `unit` 位置 */
function fillPath(from: number, to: number, unit: number): string {
  const end = from + (to - from) * Math.min(1, Math.max(0, unit));
  const large = Math.abs(end - from) > 180 ? 1 : 0;
  const [x0, y0] = polar(INNER + 5, from);
  const [x1, y1] = polar(INNER + 5, end);
  const [x2, y2] = polar(OUTER - 5, end);
  const [x3, y3] = polar(OUTER - 5, from);
  return [
    `M ${x0} ${y0}`,
    `A ${INNER + 5} ${INNER + 5} 0 ${large} 1 ${x1} ${y1}`,
    `L ${x2} ${y2}`,
    `A ${OUTER - 5} ${OUTER - 5} 0 ${large} 0 ${x3} ${y3}`,
    'Z',
  ].join(' ');
}

function clip(text: string, max = 12): string {
  const chars = [...text.trim()];
  return chars.length > max
    ? `${chars.slice(0, max).join('')}…`
    : chars.join('');
}

export function ExpressionWheel({
  interactionMode,
  onInteractionMode,
  bundle,
  index,
  values,
  height,
  baseHeight,
  onWrite,
  onHold,
  onHeightChange,
  onResetAvatar,
  onResetHeight,
  onClose,
  mode = 'modal',
  size,
}: {
  interactionMode: InteractionMode | null;
  onInteractionMode: (mode: InteractionMode) => void;
  bundle: AvatarBundle;
  index: MenuIndex;
  /** 参数当前值（动画器为准），扇区高亮与滑杆填充都读它 */
  values: Record<string, number>;
  /** 当前头像高度（米）；模型还没测出身高时为 null */
  height: number | null;
  /** 模型原始身高（米），决定高度滑杆的默认显示 */
  baseHeight: number | null;
  onWrite: (writes: ParamWrite[]) => void;
  onHold: (name: string, value: number) => () => void;
  onHeightChange: (next: number) => void;
  onResetAvatar: () => void;
  onResetHeight: () => void;
  onClose: () => void;
  /** 外壳形态：角落贴附（画布内绝对定位）或居中弹窗 */
  mode?: 'modal' | 'docked';
  /** docked 形态下的轮盘边长（px），由壳层按画布尺寸算好传进来 */
  size?: number;
}) {
  const docked = mode === 'docked';
  const t = useT();
  const rootId = index.root?.id ?? index.menu.root;
  const [stack, setStack] = useState<
    { id: string; offset: number; control?: MenuControl }[]
  >([{ id: rootId, offset: 0 }]);
  const [hoverSlot, setHoverSlot] = useState<number | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<Record<string, number>>({});
  const [heightPreview, setHeightPreview] = useState<number | null>(null);
  const [dragSlot, setDragSlot] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragRef = useRef<{
    control: MenuControl | null;
    slot: number;
    kind: 'radial' | 'axis' | 'height';
    startX: number;
    startY: number;
  } | null>(null);

  const { id: pageId, offset } = stack[stack.length - 1];
  const quickPage = pageId === QUICK_PAGE_ID;
  const page = quickPage ? null : (index.pages.get(pageId) ?? index.root);
  const quickLabel = t('model.wheel.quickActions');
  const interactionLabel = t('model.wheel.interaction');
  const hasDrag = bundle.interactions?.physBones.some(canGrab) ?? false;
  const receivers = useMemo(
    () =>
      bundle.interactions?.contacts.filter(
        (c) => c.enabled && c.allowOthers && c.parameter
      ) ?? [],
    [bundle]
  );
  const tags = useMemo(
    () => [
      '',
      ...new Set(receivers.flatMap((c) => c.collisionTags).filter(Boolean)),
    ],
    [receivers]
  );

  const options = useMemo<WheelSlot[]>(() => {
    if (pageId === INTERACTION_PAGE_ID)
      return [{ kind: 'drag' }, { kind: 'contacts' }, { kind: 'tag' }];
    if (quickPage)
      return [
        { kind: 'resetAvatar' },
        { kind: 'interaction' },
        { kind: 'resetHeight' },
        { kind: 'height' },
      ];
    const controls = (page?.controls ?? []).map<WheelSlot>((control) => ({
      kind: 'control',
      control,
    }));
    // 根页：内置的「基础选项」紧随「返回」之后（截图二的位置）
    return pageId === rootId ? [{ kind: 'quick' }, ...controls] : controls;
  }, [page, pageId, quickPage, rootId]);

  const slots = useMemo<WheelSlot[]>(() => {
    const visible = options.slice(offset, offset + WHEEL_MAX_OPTIONS);
    // 根页插入基础选项后，原来的第八个控件仍应可达。
    if (offset + visible.length < options.length)
      visible[visible.length - 1] = { kind: 'more' };
    return [{ kind: 'back' }, ...visible];
  }, [options, offset]);
  const optionCount = slots.length - 1;
  const step = wheelLayout(optionCount).step;

  // 换页后指针还在旧位置，旧扇区下标会错位高亮；清掉等下一次 pointermove 重算
  useEffect(() => {
    setHoverSlot(null);
    setPreview({});
    setHeightPreview(null);
  }, [pageId, offset]);

  const typeOf = useCallback(
    (name: string) => menuParamType(index, bundle, name),
    [bundle, index]
  );

  const current = useCallback(
    (name: string | undefined) => (name ? (values[name] ?? 0) : 0),
    [values]
  );

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 2200);
  }, []);

  // 进入子菜单或拖动 Puppet 时激活主参数，返回、关闭和取消拖动时释放。
  useEffect(() => {
    const held = new Map<string, number>();
    for (const { control } of stack)
      if (control?.param) held.set(control.param, control.value ?? 1);
    const drag = dragSlot == null ? null : dragRef.current?.control;
    if (drag?.param) held.set(drag.param, drag.value ?? 1);
    const release = [...held].map(([name, value]) => onHold(name, value));
    return () => {
      for (const end of release) end();
    };
  }, [dragSlot, onHold, stack]);

  const buttons = useRef(new Map<string, () => void>());
  useEffect(() => {
    const pending = buttons.current;
    return () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      for (const end of pending.values()) end();
    };
  }, []);

  const activate = useCallback(
    (slot: WheelSlot) => {
      switch (slot.kind) {
        case 'back':
          if (stack.length > 1) setStack((prev) => prev.slice(0, -1));
          else onClose();
          return;
        case 'quick':
          setStack((prev) => [...prev, { id: QUICK_PAGE_ID, offset: 0 }]);
          return;
        case 'more':
          setStack((prev) => [
            ...prev,
            { id: pageId, offset: offset + WHEEL_MAX_OPTIONS - 1 },
          ]);
          return;
        case 'control': {
          const control = slot.control;
          if (control.type === 'SubMenu') {
            const id = control.page;
            if (id && index.pages.has(id))
              setStack((prev) => [...prev, { id, offset: 0, control }]);
            return;
          }
          const name = control.param;
          if (
            control.type === 'Button' &&
            name &&
            (control.value ?? 1) !== 0 &&
            typeOf(name) !== 'trigger'
          ) {
            buttons.current.get(name)?.();
            const release = onHold(name, control.value ?? 1);
            const end = () => {
              clearTimeout(timer);
              buttons.current.delete(name);
              release();
            };
            const timer = setTimeout(end, 200);
            buttons.current.set(name, end);
            return;
          }
          onWrite(
            controlWrites(
              control,
              current(control.param),
              typeOf(control.param ?? '')
            )
          );
          return;
        }
        case 'height':
          return;
        case 'resetAvatar':
          onResetAvatar();
          return;
        case 'resetHeight':
          onResetHeight();
          return;
        case 'interaction':
          if (!interactionMode) showNotice(t('model.wheel.stackOnly'));
          else if (!receivers.length && !hasDrag)
            showNotice(t('model.wheel.noInteractions'));
          else
            setStack((prev) => [
              ...prev,
              { id: INTERACTION_PAGE_ID, offset: 0 },
            ]);
          return;
        case 'drag':
          if (!hasDrag) showNotice(t('model.wheel.noDrag'));
          else if (interactionMode) {
            onInteractionMode({
              ...interactionMode,
              drag: !interactionMode.drag,
            });
            showNotice(
              t(
                interactionMode.drag
                  ? 'model.wheel.dragOff'
                  : 'model.wheel.dragOn'
              )
            );
          }
          return;
        case 'contacts':
          if (!receivers.length) return showNotice(t('model.wheel.noContacts'));
          if (interactionMode) {
            onInteractionMode({
              ...interactionMode,
              contacts: !interactionMode.contacts,
            });
            showNotice(
              t(
                interactionMode.contacts
                  ? 'model.wheel.contactsOff'
                  : 'model.wheel.contactsOn'
              )
            );
          }
          return;
        case 'tag':
          if (!receivers.length) return showNotice(t('model.wheel.noContacts'));
          if (interactionMode) {
            const tag =
              tags[(tags.indexOf(interactionMode.tag) + 1) % tags.length];
            onInteractionMode({ ...interactionMode, tag });
            showNotice(tag || t('model.wheel.allTags'));
          }
          return;
      }
    },
    [
      current,
      interactionMode,
      hasDrag,
      onInteractionMode,
      receivers,
      tags,
      index,
      onClose,
      onResetAvatar,
      onResetHeight,
      onWrite,
      onHold,
      offset,
      pageId,
      showNotice,
      stack.length,
      t,
      typeOf,
    ]
  );

  // 键盘：数字 1–N 触发当前页选项（1 =「返回」之后第一个），Esc 关整个轮盘
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      const digit = Number(event.key);
      if (Number.isInteger(digit) && digit >= 1 && digit <= optionCount) {
        event.preventDefault();
        activate(slots[digit]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activate, onClose, optionCount, slots]);

  /** 指针落在扇区内的进度：0 = 扇区起点，1 = 扇区终点 */
  const pointerUnit = useCallback(
    (slot: number, event: PointerEvent) => {
      const svg = svgRef.current;
      if (!svg) return null;
      const rect = svg.getBoundingClientRect();
      const x = ((event.clientX - rect.left) / rect.width) * SIZE;
      const y = ((event.clientY - rect.top) / rect.height) * SIZE;
      const from = -90 - step / 2 + slot * step;
      const degrees = (Math.atan2(y - CX, x - CX) * 180) / Math.PI;
      const delta = (((degrees - from) % 360) + 360) % 360;
      return Math.min(1, Math.max(0, delta / step));
    },
    [step]
  );

  const handlePointerDown = (
    slotIndex: number,
    slot: WheelSlot,
    event: ReactPointerEvent<SVGPathElement>
  ) => {
    const control = slot.kind === 'control' ? slot.control : null;
    if (slot.kind === 'height' || control?.type === 'RadialPuppet') {
      event.preventDefault();
      dragRef.current = {
        control,
        slot: slotIndex,
        kind: slot.kind === 'height' ? 'height' : 'radial',
        startX: event.clientX,
        startY: event.clientY,
      };
      setDragSlot(slotIndex);
      const unit = pointerUnit(slotIndex, event.nativeEvent);
      if (unit != null) {
        if (slot.kind === 'height') {
          const next = unitToHeight(unit);
          setHeightPreview(next);
          onHeightChange(next);
        } else if (control) {
          onWrite(radialWrites(control, unit));
        }
      }
      return;
    }
    if (
      control?.type === 'TwoAxisPuppet' ||
      control?.type === 'FourAxisPuppet'
    ) {
      event.preventDefault();
      dragRef.current = {
        control,
        slot: slotIndex,
        kind: 'axis',
        startX: event.clientX,
        startY: event.clientY,
      };
      setDragSlot(slotIndex);
    }
  };

  // 拖拽期间监听 window：指针划出扇区也继续跟着走
  useEffect(() => {
    if (dragSlot == null) return;
    const move = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const unit = pointerUnit(drag.slot, event);
      if (unit == null) return;
      if (drag.kind === 'height') {
        const next = unitToHeight(unit);
        setHeightPreview(next);
        onHeightChange(next);
        return;
      }
      const control = drag.control;
      if (!control) return;
      if (drag.kind === 'radial') {
        onWrite(radialWrites(control, unit));
        setPreview((prev) => ({ ...prev, [control.name]: unit }));
      } else {
        const dx = (event.clientX - drag.startX) / 90;
        const dy = (event.clientY - drag.startY) / 90;
        const x = Math.max(-1, Math.min(1, dx));
        const y = Math.max(-1, Math.min(1, -dy));
        onWrite(axisWrites(control, x, y, typeOf));
      }
    };
    const up = () => {
      dragRef.current = null;
      setDragSlot(null);
      setPreview({});
      setHeightPreview(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('blur', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('blur', up);
    };
  }, [dragSlot, onHeightChange, onWrite, pointerUnit, typeOf]);

  /** 指针在圆环上移动：跟随圆圈 + 高亮指针所在扇区 */
  const handleSvgPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * SIZE;
    const y = ((event.clientY - rect.top) / rect.height) * SIZE;
    setCursor({ x, y });
    const radius = Math.hypot(x - CX, y - CX);
    if (radius < INNER || radius > OUTER) {
      setHoverSlot(null);
      return;
    }
    const angle = (Math.atan2(y - CX, x - CX) * 180) / Math.PI;
    setHoverSlot(wheelSlotAt(angle, step, slots.length));
  };

  const crumbs = useMemo(
    () =>
      stack
        .map(({ id }) =>
          id === QUICK_PAGE_ID
            ? quickLabel
            : id === INTERACTION_PAGE_ID
              ? interactionLabel
              : (index.pages.get(id)?.name ?? id)
        )
        .filter((name, i, list) => name && list.indexOf(name) === i),
    [index, quickLabel, interactionLabel, stack]
  );

  const pageTitle = quickPage
    ? quickLabel
    : pageId === INTERACTION_PAGE_ID
      ? interactionLabel
      : (page?.name ?? '');

  // docked 形态渲染得更小（约 420px vs 660px）：字号按比例放大，标签相应截短，
  // 否则字会缩到 ~10px、或者长标签压到相邻扇区上
  const fontScale = docked ? 1.2 : 1;
  const labelMax = docked ? 8 : 12;
  const fs = (base: number) => base * fontScale;

  /** 每个扇区显示什么（glyph 可以是 emoji，也可以是 1.12m 这种数值） */
  const describe = (slot: WheelSlot) => {
    switch (slot.kind) {
      case 'back':
        return { glyph: '↩', glyphSize: 26, label: t('model.wheel.back') };
      case 'more':
        return { glyph: '→', glyphSize: 26, label: t('model.wheel.more') };
      case 'quick':
        return { glyph: '⚡', glyphSize: 24, label: quickLabel };
      case 'height': {
        const shown = heightPreview ?? height ?? baseHeight;
        return {
          glyph: shown == null ? '—' : `${shown.toFixed(2)}m`,
          glyphSize: 15,
          label: t('model.wheel.avatarHeight'),
        };
      }
      case 'resetAvatar':
        return {
          glyph: '🔄',
          glyphSize: 22,
          label: t('model.wheel.resetAvatar'),
        };
      case 'resetHeight':
        return {
          glyph: '📐',
          glyphSize: 22,
          label: t('model.wheel.resetHeight'),
        };
      case 'interaction':
        return {
          glyph: '🖱️',
          glyphSize: 22,
          label: interactionLabel,
          tooltip: interactionLabel,
          muted: !interactionMode || (!receivers.length && !hasDrag),
        };
      case 'drag':
        return {
          glyph: interactionMode?.drag ? '☑' : '☐',
          glyphSize: 24,
          label: t('model.wheel.drag'),
          tooltip: t('model.wheel.dragOn'),
          muted: !hasDrag,
        };
      case 'contacts':
        return {
          muted: !receivers.length,
          glyph: interactionMode?.contacts ? '☑' : '☐',
          glyphSize: 24,
          label: t('model.wheel.contacts'),
          tooltip: t('model.wheel.contactsOn'),
        };
      case 'tag':
        return {
          muted: !receivers.length,
          glyph: t('model.wheel.tag'),
          glyphSize: 14,
          label: interactionMode?.tag || t('model.wheel.allTags'),
          tooltip: t('model.wheel.tagHint'),
        };
      case 'control': {
        const control = slot.control;
        return {
          glyph: menuGlyph(control),
          glyphSize: 24,
          label: control.name,
          tooltip: control.name,
        };
      }
    }
  };

  const content = (
    <div
      className={`flex flex-col gap-1 ${docked ? 'items-end' : 'items-center'}`}
    >
      <div className="text-muted-foreground flex items-center gap-1 text-[11px]">
        {crumbs.map((name, i) => (
          <span key={`${name}-${i}`} className="flex items-center gap-1">
            {i > 0 && <span className="opacity-50">/</span>}
            <span className={i === crumbs.length - 1 ? 'text-foreground' : ''}>
              {name}
            </span>
          </span>
        ))}
      </div>

      <div
        className={docked ? 'relative' : 'relative w-[min(80vh,660px)]'}
        style={docked ? { width: size } : undefined}
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="text-foreground w-full select-none"
          onPointerMove={handleSvgPointerMove}
          onPointerLeave={() => {
            setCursor(null);
            setHoverSlot(null);
          }}
        >
          {slots.map((slot, slotIndex) => {
            const from = -90 - step / 2 + slotIndex * step;
            const to = from + step;
            const mid = -90 + slotIndex * step;
            const info = describe(slot);
            const active = hoverSlot === slotIndex || dragSlot === slotIndex;
            const control = slot.kind === 'control' ? slot.control : null;
            const on =
              (slot.kind === 'drag' && interactionMode?.drag) ||
              (slot.kind === 'contacts' && interactionMode?.contacts) ||
              (control != null && isControlOn(control, current(control.param)));
            const radial =
              control?.type === 'RadialPuppet'
                ? (preview[control.name] ??
                  radialFill(current(control.subParams?.[0])))
                : slot.kind === 'height'
                  ? heightToUnit(
                      heightPreview ??
                        height ??
                        baseHeight ??
                        HEIGHT_FALLBACK_METERS
                    )
                  : null;
            const key =
              slot.kind === 'control'
                ? `c-${slot.control.name}-${slotIndex}`
                : `${slot.kind}-${slotIndex}`;
            const [tx, ty] = polar((OUTER + INNER) / 2, mid);
            const dragOnly =
              slot.kind === 'height' ||
              control?.type === 'RadialPuppet' ||
              control?.type === 'TwoAxisPuppet' ||
              control?.type === 'FourAxisPuppet';

            return (
              <g key={key}>
                {info.tooltip && <title>{info.tooltip}</title>}
                <path
                  d={sectorPath(from, to)}
                  className={`stroke-border ${
                    docked
                      ? active
                        ? 'fill-accent/90'
                        : 'fill-background/80'
                      : active
                        ? 'fill-accent'
                        : 'fill-muted'
                  } ${dragOnly ? 'cursor-crosshair' : 'cursor-pointer'} ${
                    info.muted ? 'opacity-60' : ''
                  }`}
                  strokeWidth={1}
                  onPointerDown={(event) =>
                    handlePointerDown(slotIndex, slot, event)
                  }
                  onClick={() => {
                    if (!dragOnly) activate(slot);
                  }}
                />
                {radial !== null && radial > 0 && (
                  <path
                    d={fillPath(from, to, radial)}
                    className="fill-primary/30 pointer-events-none"
                  />
                )}
                {on && (
                  <path
                    d={sectorPath(from + 0.5, to - 0.5)}
                    className="fill-primary/20 stroke-primary pointer-events-none"
                    strokeWidth={2}
                  />
                )}
                <text
                  x={tx}
                  y={ty - 8}
                  textAnchor="middle"
                  className="pointer-events-none fill-current"
                  style={{ fontSize: fs(info.glyphSize) }}
                >
                  {info.glyph}
                </text>
                <text
                  x={tx}
                  y={ty + 18}
                  textAnchor="middle"
                  className={`pointer-events-none fill-current ${info.muted ? 'opacity-60' : ''}`}
                  style={{ fontSize: fs(12) }}
                >
                  {clip(info.label, labelMax)}
                </text>
              </g>
            );
          })}

          <circle
            cx={CX}
            cy={CX}
            r={INNER - 8}
            className={`${
              docked ? 'fill-background/85' : 'fill-background'
            } stroke-border pointer-events-none`}
            strokeWidth={1}
          />
          <text
            x={CX}
            y={CX - 4}
            textAnchor="middle"
            className="pointer-events-none fill-current"
            style={{ fontSize: fs(13) }}
          >
            {clip(pageTitle, docked ? 10 : 12)}
          </text>
          <text
            x={CX}
            y={CX + 16}
            textAnchor="middle"
            className="fill-muted-foreground pointer-events-none"
            style={{ fontSize: docked ? 13.5 : 10 }}
          >
            {t('model.wheel.hint')}
          </text>

          {cursor && (
            <g className="pointer-events-none">
              <circle
                cx={cursor.x}
                cy={cursor.y}
                r={11}
                className="fill-background/30 stroke-primary"
                strokeWidth={1.5}
              />
              <circle
                cx={cursor.x}
                cy={cursor.y}
                r={2}
                className="fill-primary"
              />
            </g>
          )}
        </svg>
      </div>

      {notice && (
        <p
          className={`text-[11px] text-amber-600 ${docked ? 'bg-background/85 rounded-md px-2 py-0.5' : ''}`}
          role="status"
        >
          {notice}
        </p>
      )}
    </div>
  );

  if (docked) {
    // 贴画布右下角、入口按钮正上方：透明点击层点外面即关，不挡画布也不旋转视角
    return (
      <div className="absolute inset-0 z-20">
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('model.wheel.close')}
          onClick={onClose}
          className="absolute inset-0 cursor-default"
        />
        {/* right-14 / 按钮同样内缩：让开站点右下角悬浮的聊天按钮（fixed right-6 bottom-6 z-50） */}
        <div
          role="dialog"
          aria-label={t('model.wheel.title')}
          className="absolute right-14 bottom-12 flex flex-col items-end gap-1"
        >
          {content}
        </div>
      </div>
    );
  }

  return (
    <div
      className="bg-background/75 fixed inset-0 z-50 grid place-items-center backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t('model.wheel.title')}
    >
      <button
        type="button"
        aria-label={t('model.wheel.close')}
        onClick={onClose}
        className="border-border bg-background/80 hover:bg-muted absolute top-4 right-4 rounded-md border px-2 py-1 text-[11px]"
      >
        ✕
      </button>
      {content}
    </div>
  );
}

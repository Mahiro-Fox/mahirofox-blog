'use client';

/**
 * 功能轮盘：把 VRChat 的 Expressions Menu 画成环形菜单。
 *
 * 布局按 VRChat 实机：
 * - 最顶上固定是「返回」，其余选项与返回**等分圆周**（2 个选项 → 3 等分，4 个 → 5 等分），
 *   一页最多 8 个选项（连返回共 9 等分）；
 * - 根页第一个选项是内置的「基础选项」（Quick Actions），里面是
 *   头像高度 / 重置模型 / 重置高度 / 释放姿势 四个内置动作；
 * - 鼠标是指针处跟随的圆圈，指到哪个扇区就高亮哪个，点击触发。
 *
 * 名字与层级来自 `bundle.menu`（作者画的），内置动作文案来自 locale；
 * 图标按约定不导出，用文字 + emoji。参数写入统一交给壳层的 `onWrite`，
 * 所以和右侧参数面板永远同一个真相。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useT } from '@/i18n/dictionary-provider';
import {
  axisWrites,
  controlWrites,
  heightToUnit,
  isControlOn,
  menuGlyph,
  menuParamType,
  radialFill,
  radialWrites,
  unitToHeight,
  wheelLayout,
  wheelSlotAt,
  type MenuIndex,
  type ParamWrite,
} from '@/lib/avatar-lab/menu';
import type { AvatarBundle, MenuControl } from '@/lib/unity-animator/types';

const SIZE = 520;
const CX = SIZE / 2;
const OUTER = 238;
const INNER = 112;
/** 模型身高还没测出来时，高度进度弧的兜底（米） */
const HEIGHT_FALLBACK_METERS = 1.5;

/** 内置「基础选项」页的保留 id（不会与 bundle 的页 id 冲突） */
const QUICK_PAGE_ID = '__quick__';

type WheelSlot =
  | { kind: 'back' }
  | { kind: 'quick' }
  | { kind: 'control'; control: MenuControl }
  | { kind: 'height' }
  | { kind: 'resetAvatar' }
  | { kind: 'resetHeight' }
  | { kind: 'releasePoses' };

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
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

export function ExpressionWheel({
  bundle,
  index,
  values,
  height,
  baseHeight,
  onWrite,
  onHeightChange,
  onResetAvatar,
  onResetHeight,
  onClose,
}: {
  bundle: AvatarBundle;
  index: MenuIndex;
  /** 参数当前值（动画器为准），扇区高亮与滑杆填充都读它 */
  values: Record<string, number>;
  /** 当前头像高度（米）；模型还没测出身高时为 null */
  height: number | null;
  /** 模型原始身高（米），决定高度滑杆的默认显示 */
  baseHeight: number | null;
  onWrite: (writes: ParamWrite[]) => void;
  onHeightChange: (next: number) => void;
  onResetAvatar: () => void;
  onResetHeight: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const rootId = index.root?.id ?? index.menu.root;
  const [stack, setStack] = useState<string[]>([rootId]);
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

  const pageId = stack[stack.length - 1];
  const quickPage = pageId === QUICK_PAGE_ID;
  const page = quickPage ? null : (index.pages.get(pageId) ?? index.root);
  const quickLabel = t('avatar-lab.wheel.quickActions');

  const options = useMemo<WheelSlot[]>(() => {
    if (quickPage)
      // 与 VRChat 基础选项页同序：返回（顶部）→ 重置模型 → 释放姿势 → 重置高度 → 头像高度
      return [
        { kind: 'resetAvatar' },
        { kind: 'releasePoses' },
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

  const layout = useMemo(() => wheelLayout(options.length), [options.length]);
  const slots = useMemo<WheelSlot[]>(
    () => [{ kind: 'back' }, ...options.slice(0, layout.shown)],
    [layout.shown, options]
  );
  const step = layout.step;
  const optionCount = slots.length - 1;

  // 换页后指针还在旧位置，旧扇区下标会错位高亮；清掉等下一次 pointermove 重算
  useEffect(() => {
    setHoverSlot(null);
    setPreview({});
    setHeightPreview(null);
  }, [pageId]);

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

  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    []
  );

  const activate = useCallback(
    (slot: WheelSlot) => {
      switch (slot.kind) {
        case 'back':
          if (stack.length > 1) setStack((prev) => prev.slice(0, -1));
          else onClose();
          return;
        case 'quick':
          setStack((prev) => [...prev, QUICK_PAGE_ID]);
          return;
        case 'control': {
          const control = slot.control;
          if (control.type === 'SubMenu') {
            if (control.page && index.pages.has(control.page))
              setStack((prev) => [...prev, control.page as string]);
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
        case 'releasePoses':
          showNotice(t('avatar-lab.wheel.releasePosesHint'));
          return;
      }
    },
    [
      current,
      index,
      onClose,
      onResetAvatar,
      onResetHeight,
      onWrite,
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
      const delta = ((degrees - from) % 360 + 360) % 360;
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
    if (control?.type === 'TwoAxisPuppet' || control?.type === 'FourAxisPuppet') {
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
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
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
        .map((id) =>
          id === QUICK_PAGE_ID ? quickLabel : (index.pages.get(id)?.name ?? id)
        )
        .filter((name, i, list) => name && list.indexOf(name) === i),
    [index, quickLabel, stack]
  );

  const pageTitle = quickPage ? quickLabel : (page?.name ?? '');

  /** 每个扇区显示什么（glyph 可以是 emoji，也可以是 1.12m 这种数值） */
  const describe = (slot: WheelSlot) => {
    switch (slot.kind) {
      case 'back':
        return { glyph: '↩', glyphSize: 26, label: t('avatar-lab.wheel.back') };
      case 'quick':
        return { glyph: '⚡', glyphSize: 24, label: quickLabel };
      case 'height': {
        const shown = heightPreview ?? height ?? baseHeight;
        return {
          glyph: shown == null ? '—' : `${shown.toFixed(2)}m`,
          glyphSize: 15,
          label: t('avatar-lab.wheel.avatarHeight'),
        };
      }
      case 'resetAvatar':
        return {
          glyph: '🔄',
          glyphSize: 22,
          label: t('avatar-lab.wheel.resetAvatar'),
        };
      case 'resetHeight':
        return {
          glyph: '📐',
          glyphSize: 22,
          label: t('avatar-lab.wheel.resetHeight'),
        };
      case 'releasePoses':
        return {
          glyph: '🧘',
          glyphSize: 22,
          label: t('avatar-lab.wheel.releasePoses'),
          tooltip: t('avatar-lab.wheel.releasePosesHint'),
          muted: true,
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

  return (
    <div
      className="bg-background/75 fixed inset-0 z-50 grid place-items-center backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t('avatar-lab.wheel.title')}
    >
      <button
        type="button"
        aria-label={t('avatar-lab.wheel.close')}
        onClick={onClose}
        className="border-border bg-background/80 hover:bg-muted absolute top-4 right-4 rounded-md border px-2 py-1 text-[11px]"
      >
        ✕
      </button>

      <div className="flex flex-col items-center gap-1">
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

        <div className="relative w-[min(80vh,660px)]">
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
                control != null && isControlOn(control, current(control.param));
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
                    className={`stroke-border ${active ? 'fill-accent' : 'fill-muted'} ${
                      dragOnly ? 'cursor-crosshair' : 'cursor-pointer'
                    } ${info.muted ? 'opacity-60' : ''}`}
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
                    className="fill-current pointer-events-none"
                    style={{ fontSize: info.glyphSize }}
                  >
                    {info.glyph}
                  </text>
                  <text
                    x={tx}
                    y={ty + 18}
                    textAnchor="middle"
                    className={`pointer-events-none fill-current ${info.muted ? 'opacity-60' : ''}`}
                    style={{ fontSize: 12 }}
                  >
                    {clip(info.label)}
                  </text>
                </g>
              );
            })}

            <circle
              cx={CX}
              cy={CX}
              r={INNER - 8}
              className="fill-background stroke-border pointer-events-none"
              strokeWidth={1}
            />
            <text
              x={CX}
              y={CX - 4}
              textAnchor="middle"
              className="fill-current pointer-events-none"
              style={{ fontSize: 13 }}
            >
              {clip(pageTitle, 12)}
            </text>
            <text
              x={CX}
              y={CX + 16}
              textAnchor="middle"
              className="fill-muted-foreground pointer-events-none"
              style={{ fontSize: 10 }}
            >
              {t('avatar-lab.wheel.hint')}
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
                <circle cx={cursor.x} cy={cursor.y} r={2} className="fill-primary" />
              </g>
            )}
          </svg>
        </div>

        {notice && (
          <p className="text-amber-600 text-[11px]" role="status">
            {notice}
          </p>
        )}
        {layout.overflow > 0 && (
          <p className="text-muted-foreground text-[10px]">
            {t('avatar-lab.wheel.overflow', { count: layout.overflow })}
          </p>
        )}
      </div>
    </div>
  );
}

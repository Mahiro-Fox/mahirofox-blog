'use client';

/**
 * 功能轮盘：把 VRChat 的 Expressions Menu 画成 8 扇区环形菜单。
 *
 * 每个扇区就是菜单里的一格：换页 / 开关 / 按钮 / 径向滑杆 / 摇杆。
 * 名字与层级完全来自 `bundle.menu`（作者画的），图标按约定不导出，用文字 + emoji。
 * 交互只做一件事：把点击翻译成参数写入，交给壳层的 `setParam`——所以和右侧参数面板
 * 永远同一个真相，动画器驱动的值也会立刻反映到扇区的高亮上。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useT } from '@/i18n/dictionary-provider';
import {
  axisWrites,
  controlWrites,
  isControlOn,
  menuGlyph,
  menuParamType,
  radialFill,
  radialWrites,
  type MenuIndex,
  type ParamWrite,
} from '@/lib/avatar-lab/menu';
import type { AvatarBundle, MenuControl } from '@/lib/unity-animator/types';

const SIZE = 520;
const CX = SIZE / 2;
const OUTER = 238;
const INNER = 112;
const SLOTS = 8;
const STEP = 360 / SLOTS;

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

/** 扇区内的进度弧（径向滑杆用）：从扇区起点画到 `unit` 位置 */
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

function clip(text: string, max = 9): string {
  const chars = [...text.trim()];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

export function ExpressionWheel({
  bundle,
  index,
  values,
  onWrite,
  onClose,
}: {
  bundle: AvatarBundle;
  index: MenuIndex;
  /** 参数当前值（动画器为准），扇区高亮与滑杆填充都读它 */
  values: Record<string, number>;
  onWrite: (writes: ParamWrite[]) => void;
  onClose: () => void;
}) {
  const t = useT();
  const rootId = index.root?.id ?? index.menu.root;
  const [stack, setStack] = useState<string[]>([rootId]);
  const [hover, setHover] = useState<string | null>(null);
  const [preview, setPreview] = useState<Record<string, number>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{
    control: MenuControl;
    slot: number;
    kind: 'radial' | 'axis';
    startX: number;
    startY: number;
  } | null>(null);

  const pageId = stack[stack.length - 1];
  const page = index.pages.get(pageId) ?? index.root;
  // 一页最多 8 格（VRChat 的上限）；多出来的只能去参数面板，页脚会提示
  const controls = useMemo(() => page?.controls.slice(0, SLOTS) ?? [], [page]);
  const overflow = (page?.controls.length ?? 0) - controls.length;

  const typeOf = useCallback(
    (name: string) => menuParamType(index, bundle, name),
    [bundle, index]
  );

  const current = useCallback(
    (name: string | undefined) =>
      name ? (values[name] ?? 0) : 0,
    [values]
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // 弹层语义：Esc 一律关掉整个轮盘（退回上一页走中心的「返回」）
        event.preventDefault();
        onClose();
        return;
      }
      const slot = Number(event.key);
      if (Number.isInteger(slot) && slot >= 1 && slot <= SLOTS) {
        const control = controls[slot - 1];
        if (!control) return;
        event.preventDefault();
        if (control.type === 'SubMenu' && control.page) {
          if (index.pages.has(control.page))
            setStack((prev) => [...prev, control.page as string]);
          return;
        }
        onWrite(controlWrites(control, current(control.param), typeOf(control.param ?? '')));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [controls, current, index, onClose, onWrite, stack.length, typeOf]);

  const pointerUnit = useCallback((control: MenuControl, slot: number, event: PointerEvent) => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * SIZE;
    const y = ((event.clientY - rect.top) / rect.height) * SIZE;
    const from = -90 + slot * STEP;
    const degrees = (Math.atan2(y - CX, x - CX) * 180) / Math.PI;
    const delta = ((degrees - from) % 360 + 360) % 360;
    return {
      control,
      unit: Math.min(1, Math.max(0, delta / STEP)),
      x: (event.clientX - (dragRef.current?.startX ?? event.clientX)) / 90,
      y: (event.clientY - (dragRef.current?.startY ?? event.clientY)) / 90,
    };
  }, []);

  const handlePointerDown = (
    control: MenuControl,
    slot: number,
    event: ReactPointerEvent<SVGPathElement>
  ) => {
    if (control.type === 'RadialPuppet') {
      event.preventDefault();
      dragRef.current = {
        control,
        slot,
        kind: 'radial',
        startX: event.clientX,
        startY: event.clientY,
      };
      setDragId(control.name);
      const next = pointerUnit(control, slot, event.nativeEvent);
      if (next) onWrite(radialWrites(control, next.unit));
      return;
    }
    if (
      control.type === 'TwoAxisPuppet' ||
      control.type === 'FourAxisPuppet'
    ) {
      event.preventDefault();
      dragRef.current = {
        control,
        slot,
        kind: 'axis',
        startX: event.clientX,
        startY: event.clientY,
      };
      setDragId(control.name);
    }
  };

  // 拖拽期间监听 window：指针划出扇区也继续跟着走
  useEffect(() => {
    if (!dragId) return;
    const move = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const next = pointerUnit(drag.control, drag.slot, event);
      if (!next) return;
      if (drag.kind === 'radial') {
        onWrite(radialWrites(drag.control, next.unit));
        setPreview((prev) => ({ ...prev, [drag.control.name]: next.unit }));
      } else {
        const x = Math.max(-1, Math.min(1, next.x));
        const y = Math.max(-1, Math.min(1, -next.y));
        onWrite(axisWrites(drag.control, x, y, typeOf));
      }
    };
    const up = () => {
      dragRef.current = null;
      setDragId(null);
      setPreview({});
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, [dragId, onWrite, pointerUnit, typeOf]);

  const activate = (control: MenuControl) => {
    if (control.type === 'SubMenu') {
      if (control.page && index.pages.has(control.page))
        setStack((prev) => [...prev, control.page as string]);
      return;
    }
    onWrite(controlWrites(control, current(control.param), typeOf(control.param ?? '')));
  };

  const crumbs = useMemo(
    () =>
      stack
        .map((id) => index.pages.get(id)?.name ?? id)
        .filter((name, i, list) => name && list.indexOf(name) === i),
    [index, stack]
  );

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
        className="absolute top-4 right-4 border-border bg-background/80 hover:bg-muted rounded-md border px-2 py-1 text-[11px]"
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
          >
            {Array.from({ length: SLOTS }, (_, slot) => {
              const from = -90 + slot * STEP;
              const to = from + STEP;
              const control = controls[slot];
              const key = control?.name ?? `empty-${slot}`;
              const active = hover === key;
              const on = control ? isControlOn(control, current(control.param)) : false;
              const radial =
                control?.type === 'RadialPuppet'
                  ? (preview[control.name] ??
                    radialFill(current(control.subParams?.[0])))
                  : null;

              return (
                <g key={key}>
                  <path
                    d={sectorPath(from, to)}
                    className={`stroke-border ${
                      active ? 'fill-accent' : 'fill-muted'
                    } ${control ? 'cursor-pointer' : ''}`}
                    strokeWidth={1}
                    onPointerEnter={() => control && setHover(key)}
                    onPointerLeave={() => setHover((prev) => (prev === key ? null : prev))}
                    onPointerDown={(event) =>
                      control && handlePointerDown(control, slot, event)
                    }
                    onClick={() => control && control.type !== 'RadialPuppet' && activate(control)}
                  />
                  {control?.type === 'RadialPuppet' && radial !== null && radial > 0 && (
                    <path
                      d={fillPath(from, to, radial)}
                      className="fill-primary/30 pointer-events-none"
                    />
                  )}
                  {on && (
                    <path
                      d={sectorPath(from + 0.6, to - 0.6)}
                      className="fill-primary/20 stroke-primary pointer-events-none"
                      strokeWidth={2}
                    />
                  )}
                  {control && (
                    <>
                      <text
                        x={polar((OUTER + INNER) / 2, from + STEP / 2)[0]}
                        y={polar((OUTER + INNER) / 2, from + STEP / 2)[1] - 10}
                        textAnchor="middle"
                        className="pointer-events-none"
                        style={{ fontSize: 24 }}
                      >
                        {menuGlyph(control)}
                      </text>
                      <text
                        x={polar((OUTER + INNER) / 2, from + STEP / 2)[0]}
                        y={polar((OUTER + INNER) / 2, from + STEP / 2)[1] + 16}
                        textAnchor="middle"
                        className="fill-current pointer-events-none"
                        style={{ fontSize: 12 }}
                      >
                        {clip(control.name)}
                      </text>
                    </>
                  )}
                </g>
              );
            })}

            <circle
              cx={CX}
              cy={CX}
              r={INNER - 8}
              className="fill-background stroke-border"
              strokeWidth={1}
            />
            <text
              x={CX}
              y={CX - 6}
              textAnchor="middle"
              className="fill-current pointer-events-none"
              style={{ fontSize: 13 }}
            >
              {clip(page?.name ?? '', 10)}
            </text>
            <text
              x={CX}
              y={CX + 14}
              textAnchor="middle"
              className="fill-muted-foreground pointer-events-none"
              style={{ fontSize: 10 }}
            >
              {t('avatar-lab.wheel.hint')}
            </text>
          </svg>

          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <button
              type="button"
              onClick={() => {
                if (stack.length > 1) setStack((prev) => prev.slice(0, -1));
                else onClose();
              }}
              className="border-border bg-background/85 hover:bg-muted pointer-events-auto mt-[86px] rounded-md border px-2 py-0.5 text-[11px]"
            >
              {stack.length > 1 ? t('avatar-lab.wheel.back') : t('avatar-lab.wheel.close')}
            </button>
          </div>
        </div>

        {overflow > 0 && (
          <p className="text-muted-foreground text-[10px]">
            {t('avatar-lab.wheel.overflow', { count: overflow })}
          </p>
        )}
      </div>
    </div>
  );
}

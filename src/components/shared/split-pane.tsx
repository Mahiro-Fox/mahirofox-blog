'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { cn } from '@/utils/utils';

/** 方向键单次调整的像素；按住 Shift 会乘以此倍数 */
const KEYBOARD_STEP = 16;
const KEYBOARD_STEP_LARGE = 64;

interface SplitPaneProps {
  left: ReactNode;
  /** 右侧栏；传 `null` 时不渲染分隔条与右栏，左侧独占宽度（用于「面板默认收起」） */
  right?: ReactNode;
  /** 右侧初始宽度（px），仅在 xl 及以上生效 */
  defaultRightWidth?: number;
  /** 右侧最小宽度（px） */
  minRightWidth?: number;
  /** 左侧最小宽度（px），决定分隔条能往左拖到哪 */
  minLeftWidth?: number;
  /** 传入后把拖动结果存进 localStorage，刷新仍是上次的宽度 */
  storageKey?: string;
  className?: string;
}

function readStoredWidth(key: string | undefined, fallback: number): number {
  if (!key) return fallback;
  try {
    const value = Number.parseInt(window.localStorage.getItem(key) ?? '', 10);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  } catch {
    return fallback;
  }
}

/**
 * 左右两栏 + 可拖动分隔条（对标 antd `Splitter`）。
 *
 * 宽度只用 CSS 变量下发给右侧栏，并且加 `xl:` 前缀 —— 窄屏是上下堆叠，
 * 根本不读这个值，因此不需要 `useMediaQuery`，也就没有 SSR 首屏宽度跳变。
 *
 * 拖动用 Pointer Events + `setPointerCapture`，鼠标/触屏/触控笔同一套代码，
 * 指针跑到分隔条外面也不会丢事件。
 */
export function SplitPane({
  left,
  right,
  defaultRightWidth = 440,
  minRightWidth = 320,
  minLeftWidth = 420,
  storageKey,
  className,
}: SplitPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const [rightWidth, setRightWidth] = useState(defaultRightWidth);
  const [dragging, setDragging] = useState(false);

  const clampWidth = useCallback(
    (width: number) => {
      const total = containerRef.current?.getBoundingClientRect().width ?? 0;
      // 窄屏上下堆叠，宽度无意义；此时不要截断持久化的值，否则拉窄窗口一次就回不去了
      if (total <= 0 || total < minLeftWidth + minRightWidth) {
        return Math.max(width, minRightWidth);
      }
      return Math.min(Math.max(width, minRightWidth), total - minLeftWidth);
    },
    [minLeftWidth, minRightWidth]
  );

  const persist = useCallback(
    (width: number) => {
      if (!storageKey) return;
      try {
        window.localStorage.setItem(storageKey, String(Math.round(width)));
      } catch {
        // 隐私模式 / 配额满：宽度记不住不影响使用
      }
    },
    [storageKey]
  );

  // localStorage 只有浏览器端有，挂载后再读，避免 hydration 不一致
  useEffect(() => {
    if (!storageKey) return;
    setRightWidth(clampWidth(readStoredWidth(storageKey, defaultRightWidth)));
  }, [clampWidth, defaultRightWidth, storageKey]);

  // 窗口缩放 / 侧边栏折叠后重新夹一次，别让右侧栏把左侧挤没
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      setRightWidth((current) => clampWidth(current));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [clampWidth]);

  // 拖动中锁定光标与选区：否则快速拖动会选中页面文字，指针也会在越过子元素时变形状
  useEffect(() => {
    if (!dragging) return;
    const { body } = document;
    const cursor = body.style.cursor;
    const userSelect = body.style.userSelect;
    body.style.cursor = 'col-resize';
    body.style.userSelect = 'none';
    return () => {
      body.style.cursor = cursor;
      body.style.userSelect = userSelect;
    };
  }, [dragging]);

  const applyClientX = (clientX: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    // 分隔条位置即边界：右侧宽度 = 容器右边缘 - 指针
    setRightWidth(clampWidth(rect.right - clientX));
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    setDragging(true);
    applyClientX(event.clientX);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    applyClientX(event.clientX);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    // 用松手那一刻的指针位置算宽度，而不是读 state —— 同帧内 move/up 连发时 state 可能还是上一帧的
    const rect = containerRef.current?.getBoundingClientRect();
    persist(rect ? clampWidth(rect.right - event.clientX) : rightWidth);
  };

  const commit = (width: number) => {
    const next = clampWidth(width);
    setRightWidth(next);
    persist(next);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? KEYBOARD_STEP_LARGE : KEYBOARD_STEP;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      commit(rightWidth + step);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      commit(rightWidth - step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      commit(minRightWidth);
    }
  };

  return (
    <div
      ref={containerRef}
      className={cn(
        'flex flex-col gap-4 xl:flex-row xl:items-start xl:gap-0',
        className
      )}
      style={
        {
          '--split-right-width': `${Math.round(rightWidth)}px`,
        } as CSSProperties
      }
    >
      <div className="min-w-0 flex-1">{left}</div>

      {right ? (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整左右两栏宽度"
            aria-valuemin={minRightWidth}
            aria-valuenow={Math.round(rightWidth)}
            aria-valuetext={`右侧栏 ${Math.round(rightWidth)} 像素`}
            tabIndex={0}
            title="拖动调整宽度 · 双击复位"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onDoubleClick={() => commit(defaultRightWidth)}
            onKeyDown={handleKeyDown}
            className={cn(
              'group relative hidden w-3 shrink-0 cursor-col-resize touch-none self-stretch',
              'xl:flex xl:items-center xl:justify-center',
              'focus-visible:outline-none'
            )}
          >
            {/* 竖线：占满整列高度，hover / 拖动时加粗上色 */}
            <span
              className={cn(
                'bg-border absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-all',
                'group-hover:bg-primary/50 group-focus-visible:bg-primary/50',
                dragging && 'bg-primary w-0.5'
              )}
            />
            {/* 中间的抓手，提示这里可以拖 */}
            <span
              className={cn(
                'bg-muted-foreground/40 relative h-8 w-[3px] rounded-full transition-colors',
                'group-hover:bg-primary/70',
                dragging && 'bg-primary'
              )}
            />
          </div>

          <div className="w-full shrink-0 xl:w-[var(--split-right-width)]">
            {right}
          </div>
        </>
      ) : null}
    </div>
  );
}

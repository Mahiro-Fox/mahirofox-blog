'use client';

import { useId, useLayoutEffect, useRef } from 'react';
import { cn } from '@/utils/utils';

interface MorphingTextProps {
  text: string;
  className?: string;
  duration?: number;
}

// 保留 Magic UI 的双层模糊与阈值滤镜，改由外部文本变化触发单次过渡。
function setStyles(layer: HTMLSpanElement, fraction: number) {
  layer.style.filter = `blur(${Math.min(8 / fraction - 8, 100)}px)`;
  layer.style.opacity = String(Math.pow(fraction, 0.4));
}

export function MorphingText({
  text,
  className,
  duration = 1000,
}: MorphingTextProps) {
  const filterId = useId();
  const layers = useRef<HTMLSpanElement>(null);
  const previous = useRef<HTMLSpanElement>(null);
  const current = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const container = layers.current!;
    const from = previous.current!;
    const to = current.current!;
    // 淡出途中接到下一句时，从旧字幕当前的可见程度继续过渡。
    const remaining =
      !to.textContent && from.textContent
        ? Math.pow(Number(from.style.opacity), 2.5)
        : 1;
    if (to.textContent && to.textContent !== text) {
      from.textContent = to.textContent;
    }
    to.textContent = text;

    function finish() {
      container.style.filter = '';
      from.textContent = '';
      from.style.filter = '';
      to.style.filter = '';
      to.style.opacity = '1';
    }

    if (
      (!text && !from.textContent) ||
      duration <= 0 ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      finish();
      return;
    }

    // 单句进出时不用阈值裁切，避免细笔画在淡出刚开始时就消失。
    container.style.filter =
      text && from.textContent ? `url(#${filterId}) blur(0.6px)` : '';
    const start = performance.now();
    let frame: number;
    function animate(now: number) {
      const fraction = Math.max(0, (now - start) / duration);
      if (fraction >= 1) {
        finish();
        return;
      }
      setStyles(from, remaining * (1 - fraction));
      setStyles(to, fraction);
      frame = requestAnimationFrame(animate);
    }
    animate(start);
    return () => cancelAnimationFrame(frame);
  }, [text, duration, filterId]);

  return (
    <span className={cn('block text-center', className)}>
      <span className="sr-only">{text}</span>
      <span ref={layers} aria-hidden="true" className="grid items-center">
        <span ref={previous} className="col-start-1 row-start-1" />
        <span ref={current} className="col-start-1 row-start-1" />
      </span>
      <svg aria-hidden="true" className="absolute size-0">
        <defs>
          <filter id={filterId}>
            <feColorMatrix
              in="SourceGraphic"
              type="matrix"
              values="1 0 0 0 0
                      0 1 0 0 0
                      0 0 1 0 0
                      0 0 0 255 -140"
            />
          </filter>
        </defs>
      </svg>
    </span>
  );
}

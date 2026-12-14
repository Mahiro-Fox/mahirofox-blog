'use client';

import { useT } from '@/i18n/dictionary-provider';

/**
 * VRChat 的 8 个手势（0–7）。顺序不能改：Gesture 层按数值挑 state，
 * 名字与 VRChat 客户端的手势图标一致。
 */
export const GESTURE_VALUES = [0, 1, 2, 3, 4, 5, 6, 7] as const;

export type GestureParam = 'GestureLeft' | 'GestureRight' | 'Voice';

/**
 * 手势盘：左右手各 8 个 + Voice 滑杆，直接写 GestureLeft / GestureRight / Voice。
 * 三个都是 VRChat 内置参数，但不是每个模型都接（比如 eku 没有 `Voice`），
 * 所以按 `available` 只渲染模型真的声明了的那些。
 */
export function GesturePad({
  left,
  right,
  voice,
  available,
  onChange,
}: {
  left: number;
  right: number;
  voice: number;
  available: { left: boolean; right: boolean; voice: boolean };
  onChange: (param: GestureParam, value: number) => void;
}) {
  const t = useT();
  const rows: { param: GestureParam; label: string; value: number }[] = [];
  if (available.left)
    rows.push({
      param: 'GestureLeft',
      label: t('avatar-lab.gesture.left'),
      value: left,
    });
  if (available.right)
    rows.push({
      param: 'GestureRight',
      label: t('avatar-lab.gesture.right'),
      value: right,
    });

  return (
    <div className="space-y-1">
      {rows.map((row) => (
        <div key={row.param} className="flex items-start gap-1">
          <span className="text-muted-foreground w-3 shrink-0 pt-1 text-[10px]">
            {row.label}
          </span>
          <div className="grid flex-1 grid-cols-4 gap-1">
            {GESTURE_VALUES.map((gesture) => {
              const name = t(`avatar-lab.gesture.${gesture}`);
              const active = Math.round(row.value) === gesture;
              return (
                <button
                  key={gesture}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange(row.param, gesture)}
                  title={`${row.param} = ${gesture}（${name}）`}
                  className={`truncate rounded border px-1 py-0.5 text-[10px] ${
                    active
                      ? 'border-foreground/40 bg-muted'
                      : 'border-border text-muted-foreground hover:bg-muted'
                  }`}
                >
                  {name}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {available.voice && (
        <div className="flex items-center gap-2 pt-0.5">
          <span className="text-muted-foreground w-8 shrink-0 text-[10px]">
            {t('avatar-lab.voice')}
          </span>
          <input
            type="range"
            aria-label={t('avatar-lab.voice')}
            min={0}
            max={1}
            step={0.01}
            value={voice}
            onChange={(event) => onChange('Voice', Number(event.target.value))}
            className="h-1 min-w-0 flex-1"
          />
          <span className="text-muted-foreground w-8 shrink-0 text-right text-[10px] tabular-nums">
            {voice.toFixed(2)}
          </span>
        </div>
      )}
    </div>
  );
}

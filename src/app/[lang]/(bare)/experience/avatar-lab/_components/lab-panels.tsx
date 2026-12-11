'use client';

import type { LabPlayableStat } from './lab-canvas';

/**
 * VRChat 的 8 个手势。`GestureLeft` / `GestureRight` 是 int，0 是中立。
 * 名字与 VRChat 客户端的手势图标一致（Fist / HandOpen / FingerPoint / Victory /
 * RockNRoll / HandGun / ThumbsUp），顺序不能改——Gesture 层是按值挑 state 的。
 */
export const GESTURES: { value: number; label: string }[] = [
  { value: 0, label: '中立' },
  { value: 1, label: '握拳' },
  { value: 2, label: '张开' },
  { value: 3, label: '指' },
  { value: 4, label: '胜利' },
  { value: 5, label: '摇滚' },
  { value: 6, label: '手枪' },
  { value: 7, label: '赞' },
];

/** 手势盘：左右手各 8 个，直接写 GestureLeft / GestureRight */
export function GesturePad({
  left,
  right,
  onChange,
}: {
  left: number;
  right: number;
  onChange: (hand: 'GestureLeft' | 'GestureRight', value: number) => void;
}) {
  return (
    <div className="space-y-1">
      {(
        [
          ['GestureLeft', '左', left],
          ['GestureRight', '右', right],
        ] as const
      ).map(([param, label, value]) => (
        <div key={param} className="flex items-center gap-1">
          <span className="text-muted-foreground w-3 shrink-0 text-[10px]">
            {label}
          </span>
          {GESTURES.map((gesture) => (
            <button
              key={gesture.value}
              type="button"
              onClick={() => onChange(param, gesture.value)}
              title={`${param} = ${gesture.value}（${gesture.label}）`}
              className={`flex-1 rounded border px-0.5 py-0.5 text-[10px] ${
                Math.round(value) === gesture.value
                  ? 'border-foreground/40 bg-muted'
                  : 'border-border text-muted-foreground hover:bg-muted'
              }`}
            >
              {gesture.label}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** 五个播放层的实时权重；点行内的加减直接改权重（验收用） */
export function PlayableWeights({
  playables,
  onWeight,
}: {
  playables: LabPlayableStat[];
  onWeight: (id: string, weight: number) => void;
}) {
  if (playables.length === 0) return null;
  return (
    <div className="space-y-0.5 font-mono text-[10px]">
      {playables.map((item) => (
        <div key={item.id} className="flex items-center gap-1">
          <span className="w-16 shrink-0 truncate">{item.id}</span>
          <span className="text-muted-foreground w-8 shrink-0">
            {item.blend === 'additive' ? 'add' : 'ovr'}
          </span>
          <span className="w-14 shrink-0 tabular-nums opacity-70">
            {item.weight.toFixed(2)}
          </span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={item.weight}
            onChange={(event) => onWeight(item.id, Number(event.target.value))}
            className="h-1 min-w-0 flex-1"
            aria-label={`${item.id} 播放层权重`}
          />
          <span className="text-muted-foreground w-8 shrink-0 text-right">
            {item.layers}层
          </span>
        </div>
      ))}
    </div>
  );
}

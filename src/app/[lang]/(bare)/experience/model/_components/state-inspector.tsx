'use client';

import { useMemo, useState } from 'react';
import { useT } from '@/i18n/dictionary-provider';
import type { LabLayerStat, LabPlayableStat, LabStats } from './lab-canvas';

/**
 * 状态检查器：播放层权重 + 每个控制器层的当前 state / 有效权重 / crossfade 进度。
 * 零权重层照常列出（它们靠 setParams 驱动别的层），只是压暗。
 */
export function StateInspector({
  playables,
  layers,
  solo,
  onSolo,
  onWeight,
  debug,
  ignored,
  constraints,
  missing,
}: {
  playables: LabPlayableStat[];
  layers: LabLayerStat[];
  solo: { name: string; playable: string; index: number } | null;
  onSolo: (name: string, playable: string, index: number) => void;
  onWeight: (id: string, weight: number) => void;
  debug: boolean;
  ignored?: Record<string, number>;
  constraints?: LabStats['constraints'];
  missing?: { node: number; morph: number; material: number };
}) {
  const t = useT();
  const [onlyContributing, setOnlyContributing] = useState(false);

  const grouped = useMemo(() => {
    const map = new Map<string, LabLayerStat[]>();
    for (const layer of layers) {
      const list = map.get(layer.playable) ?? [];
      list.push(layer);
      map.set(layer.playable, list);
    }
    return [...map.entries()];
  }, [layers]);

  const contributing = layers.filter((layer) => layer.contributing).length;
  const ignoredEntries = Object.entries(ignored ?? {}).filter(
    ([, count]) => count > 0
  );

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <div className="text-muted-foreground text-[11px]">
          {t('model.playables')}
        </div>
        {playables.map((item) => (
          <div key={item.id} className="flex items-center gap-1.5">
            <span className="w-14 shrink-0 truncate font-mono text-[10px]">
              {item.id}
            </span>
            <span className="text-muted-foreground w-8 shrink-0 text-[10px]">
              {t(
                item.blend === 'additive'
                  ? 'model.playables.additive'
                  : 'model.playables.override'
              )}
            </span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={item.weight}
              onChange={(event) =>
                onWeight(item.id, Number(event.target.value))
              }
              className="h-1 min-w-0 flex-1"
              aria-label={`${item.id} weight`}
            />
            <span className="w-8 shrink-0 text-right font-mono text-[10px] tabular-nums">
              {item.weight.toFixed(2)}
            </span>
            <span className="text-muted-foreground w-8 shrink-0 text-right text-[10px]">
              {item.layers}
            </span>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-[11px]">
          {t('model.layers')} ·{' '}
          {t('model.layers.summary', {
            contributing,
            total: layers.length,
          })}
        </span>
        <label className="text-muted-foreground flex shrink-0 items-center gap-1 text-[10px]">
          <input
            type="checkbox"
            checked={onlyContributing}
            onChange={(event) => setOnlyContributing(event.target.checked)}
          />
          {t('model.layers.only_contributing')}
        </label>
      </div>

      {solo && (
        <div className="flex items-center gap-1 text-[10px]">
          <span className="text-amber-600">
            {t('model.debug.solo')}: {solo.playable}/{solo.index} {solo.name}
          </span>
          <button
            type="button"
            className="underline"
            onClick={() => onSolo(solo.name, solo.playable, solo.index)}
          >
            {t('model.layers.solo_clear')}
          </button>
        </div>
      )}

      <div className="space-y-1 font-mono text-[10px]">
        {grouped.map(([playable, list]) => {
          const rows = onlyContributing
            ? list.filter((layer) => layer.contributing)
            : list;
          return (
            <div key={playable}>
              <div className="text-muted-foreground/70 py-0.5 font-mono text-[10px]">
                {playable} · {list.length}
              </div>
              {rows.map((layer) => {
                const isSolo =
                  solo?.index === layer.index &&
                  solo.playable === layer.playable;
                return (
                  <button
                    key={`${layer.playable}/${layer.index}/${layer.name}`}
                    type="button"
                    onClick={() =>
                      onSolo(layer.name, layer.playable, layer.index)
                    }
                    title={`${layer.playable}/${layer.index} ${layer.name}`}
                    className={`flex w-full items-center gap-1 rounded px-1 py-0.5 text-left font-mono text-[10px] ${
                      isSolo
                        ? 'bg-muted'
                        : layer.contributing
                          ? 'hover:bg-muted/50'
                          : 'text-muted-foreground/60 hover:bg-muted/50'
                    }`}
                  >
                    <span className="w-6 shrink-0 text-right tabular-nums opacity-60">
                      {layer.index}
                    </span>
                    <span className="w-7 shrink-0 text-center tabular-nums opacity-80">
                      {layer.weight.toFixed(2)}
                    </span>
                    {layer.mask >= 0 && (
                      <span
                        className="shrink-0 text-amber-500"
                        title={t('model.layers.mask')}
                      >
                        M
                      </span>
                    )}
                    <span className="truncate">{layer.state}</span>
                    {layer.progress !== null && (
                      <span className="ml-auto shrink-0 opacity-60">
                        {(layer.progress * 100).toFixed(0)}%
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
        {layers.length === 0 && (
          <p className="text-[11px] text-amber-600">
            {t('model.layers.empty')}
          </p>
        )}
      </div>

      {debug && (
        <div className="border-border space-y-1 rounded-lg border p-2 text-[10px]">
          <div className="text-muted-foreground">{t('model.debug.title')}</div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono">
            <span className="text-muted-foreground">
              {t('model.debug.missing')}:
            </span>
            <span
              className={missing && missing.node > 0 ? 'text-amber-500' : ''}
            >
              {t('model.stats.missing_node', {
                count: missing?.node ?? 0,
              })}
            </span>
            <span
              className={missing && missing.morph > 0 ? 'text-amber-500' : ''}
            >
              {t('model.stats.missing_morph', {
                count: missing?.morph ?? 0,
              })}
            </span>
            <span
              className={
                missing && missing.material > 0 ? 'text-amber-500' : ''
              }
            >
              {t('model.stats.missing_material', {
                count: missing?.material ?? 0,
              })}
            </span>
          </div>
          {constraints &&
            (constraints.total > 0 ||
              constraints.missing.length > 0 ||
              constraints.unsupported.length > 0) && (
              <div className="font-mono">
                {t('model.debug.constraints', {
                  applied: constraints.applied,
                  total: constraints.total,
                  passes: constraints.passes,
                })}
                {constraints.cycles > 0 && (
                  <span
                    className={constraints.unconverged ? 'text-amber-500' : ''}
                  >
                    {' · '}
                    {t('model.debug.constraint_cycles', {
                      cycles: constraints.cycles,
                      unconverged: constraints.unconverged,
                    })}
                  </span>
                )}
                {constraints.missing.length > 0 && (
                  <span className="text-amber-500">
                    {' '}
                    · {t('model.debug.constraint_missing')}{' '}
                    {constraints.missing.slice(0, 3).join(', ')}
                  </span>
                )}
                {constraints.unsupported.length > 0 && (
                  <span className="text-muted-foreground">
                    {' '}
                    · {t('model.debug.constraint_unsupported')}{' '}
                    {constraints.unsupported.join(', ')}
                  </span>
                )}
              </div>
            )}
          <div className="font-mono">
            <span className="text-muted-foreground">
              {t('model.debug.ignored')}:
            </span>{' '}
            {ignoredEntries.length === 0
              ? t('model.debug.none')
              : ignoredEntries
                  .map(([key, count]) => `${key}×${count}`)
                  .join(' ')}
          </div>
        </div>
      )}
    </div>
  );
}

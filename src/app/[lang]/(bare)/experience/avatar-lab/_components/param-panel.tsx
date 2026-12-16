'use client';

import { useMemo, useState } from 'react';
import { useT } from '@/i18n/dictionary-provider';
import {
  defaultOpenGroups,
  filterParams,
  groupParams,
} from '@/lib/avatar-lab/param-groups';
import type { ParamRange, ParamUsage } from '@/lib/avatar-lab/param-roles';
import type { BundleParam } from '@/lib/unity-animator/types';

/** 常用区里一个参数的固定开关（☆ / ★） */
export interface PinToggle {
  pinned: boolean;
  onToggle: (next: boolean) => void;
}

function PinButton({ pin }: { pin: PinToggle }) {
  const t = useT();
  return (
    <button
      type="button"
      aria-pressed={pin.pinned}
      aria-label={t(
        pin.pinned ? 'avatar-lab.quick.unpin' : 'avatar-lab.quick.pin'
      )}
      title={t(pin.pinned ? 'avatar-lab.quick.unpin' : 'avatar-lab.quick.pin')}
      onClick={(event) => {
        event.stopPropagation();
        pin.onToggle(!pin.pinned);
      }}
      className={`shrink-0 px-1 leading-none ${
        pin.pinned
          ? 'text-amber-500'
          : 'text-muted-foreground/50 hover:text-foreground'
      }`}
    >
      {pin.pinned ? '★' : '☆'}
    </button>
  );
}

/**
 * 「没有任何动画读它」的标记。
 * 这种参数在 Unity 里也没接（不是运行时漏跑），提示一下省得反复试。
 */
function UnusedMark() {
  const t = useT();
  return (
    <span
      title={t('avatar-lab.params.unused')}
      className="text-muted-foreground/40 shrink-0 cursor-help text-[9px] leading-none"
    >
      ∅
    </span>
  );
}

/** 单个参数控件：bool / trigger 是按钮，int 加减，float 滑杆 */
export function ParamRow({
  param,
  range,
  value,
  onChange,
  pin,
  unused,
}: {
  param: BundleParam;
  range?: ParamRange;
  value: number;
  onChange: (value: number) => void;
  pin?: PinToggle;
  unused?: boolean;
}) {
  const t = useT();

  if (param.type === 'bool' || param.type === 'trigger') {
    const on = value > 0;
    return (
      <div className="flex items-stretch gap-0.5">
        <button
          type="button"
          onClick={() => onChange(param.type === 'trigger' ? 1 : on ? 0 : 1)}
          aria-pressed={on}
          className={`flex min-w-0 flex-1 items-center justify-between gap-1 rounded-md border px-2 py-1 text-[11px] ${
            on
              ? 'border-foreground/40 bg-muted'
              : 'border-border hover:bg-muted'
          }`}
        >
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate font-mono">{param.name}</span>
            {unused && <UnusedMark />}
          </span>
          <span
            className={`shrink-0 ${on ? 'text-emerald-500' : 'text-muted-foreground'}`}
          >
            {param.type === 'trigger'
              ? t(on ? 'avatar-lab.trigger.fired' : 'avatar-lab.trigger.fire')
              : t(on ? 'avatar-lab.bool.on' : 'avatar-lab.bool.off')}
          </span>
        </button>
        {pin && <PinButton pin={pin} />}
      </div>
    );
  }

  if (param.type === 'int') {
    return (
      <div className="border-border flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]">
        {pin && <PinButton pin={pin} />}
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate font-mono">{param.name}</span>
          {unused && <UnusedMark />}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label={`${param.name} -1`}
            className="px-1"
            onClick={() => onChange(value - 1)}
          >
            −
          </button>
          <span className="w-6 text-center tabular-nums">
            {Math.round(value)}
          </span>
          <button
            type="button"
            aria-label={`${param.name} +1`}
            className="px-1"
            onClick={() => onChange(value + 1)}
          >
            +
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="border-border rounded-md border px-2 py-1 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        {pin && <PinButton pin={pin} />}
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate font-mono">{param.name}</span>
          {unused && <UnusedMark />}
        </span>
        <span className="text-muted-foreground shrink-0 tabular-nums">
          {value.toFixed(2)}
        </span>
      </div>
      <input
        type="range"
        aria-label={param.name}
        title={range && `${range.min} ～ ${range.max}`}
        min={range?.min ?? 0}
        max={range?.max ?? 1}
        step={0.01}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="mt-1 w-full"
      />
    </div>
  );
}

/**
 * 常用区：换装开关一排 + 滑杆两列。
 * 内容来自「按状态机用法推断」或用户自选（见 `param-roles.ts` / `quick-pins.ts`），
 * 因此换模型不需要改任何常量；每个条目都能 ✕ / ★ 移出。
 */
export function QuickPanel({
  switches,
  usage,
  tuners,
  values,
  source,
  onChange,
  onUnpin,
}: {
  switches: BundleParam[];
  usage: ReadonlyMap<string, ParamUsage> | null;
  tuners: BundleParam[];
  values: Record<string, number>;
  source: 'suggested' | 'pinned';
  onChange: (name: string, value: number) => void;
  onUnpin: (name: string) => void;
}) {
  const t = useT();
  const empty = switches.length === 0 && tuners.length === 0;

  return (
    <div className="space-y-1.5">
      {empty ? (
        <p className="text-muted-foreground text-[10px] leading-relaxed">
          {t('avatar-lab.quick.empty')}
        </p>
      ) : (
        <>
          {switches.length > 0 && (
            <div className="grid grid-cols-2 gap-1">
              {switches.map((param) => {
                const on = (values[param.name] ?? 0) > 0;
                return (
                  <div key={param.name} className="flex items-stretch gap-0.5">
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => onChange(param.name, on ? 0 : 1)}
                      className={`min-w-0 flex-1 truncate rounded-md border px-2 py-1 font-mono text-[11px] ${
                        on
                          ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-600'
                          : 'border-border text-muted-foreground hover:bg-muted'
                      }`}
                    >
                      {param.name.replace(/_ENABLE$/i, '')}
                    </button>
                    <button
                      type="button"
                      aria-label={t('avatar-lab.quick.unpin')}
                      title={t('avatar-lab.quick.unpin')}
                      onClick={() => onUnpin(param.name)}
                      className="text-muted-foreground/50 hover:text-foreground shrink-0 px-1 text-[10px] leading-none"
                    >
                      ✕
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {tuners.length > 0 && (
            <div className="grid grid-cols-2 gap-1">
              {tuners.map((param) => (
                <div
                  key={param.name}
                  className={
                    param.type === 'float' || param.type === 'int'
                      ? 'col-span-2'
                      : ''
                  }
                >
                  <ParamRow
                    param={param}
                    range={usage?.get(param.name)?.range}
                    value={values[param.name] ?? 0}
                    onChange={(value) => onChange(param.name, value)}
                    pin={{
                      pinned: true,
                      onToggle: () => onUnpin(param.name),
                    }}
                  />
                </div>
              ))}
            </div>
          )}
          <p className="text-muted-foreground/70 text-[10px]">
            {t(
              source === 'pinned'
                ? 'avatar-lab.quick.pinned'
                : 'avatar-lab.quick.inferred'
            )}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * 完整参数面板：搜索 + 自动分组。
 * 被常用区 / 手势盘占用的参数不再出现在分组里（`excluded`），搜索时单独列出。
 */
export function ParamPanel({
  params,
  usage,
  values,
  onChange,
  excluded,
  pins,
  unused,
  onTogglePin,
}: {
  params: BundleParam[];
  usage: ReadonlyMap<string, ParamUsage> | null;
  values: Record<string, number>;
  onChange: (name: string, value: number) => void;
  excluded: ReadonlySet<string>;
  pins: ReadonlySet<string>;
  /** 没有任何动画读的参数（拖了也不会有反应） */
  unused: ReadonlySet<string>;
  onTogglePin: (name: string, next: boolean) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  // 只记用户显式改过的组：没记录的按 `defaultOpenGroups` 的默认值
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const groups = useMemo(
    () => groupParams(params, excluded),
    [params, excluded]
  );
  const defaults = useMemo(() => defaultOpenGroups(groups), [groups]);
  const filtered = useMemo(
    () => filterParams(groups, params, query, excluded),
    [groups, params, query, excluded]
  );
  const searching = query.trim().length > 0;
  const total = filtered.groups.reduce(
    (sum, group) => sum + group.params.length,
    0
  );

  return (
    <div className="space-y-1.5">
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('avatar-lab.params.search_placeholder')}
        aria-label={t('avatar-lab.params.search')}
        className="border-border focus:border-foreground/40 w-full rounded-md border bg-transparent px-2 py-1 text-[11px] outline-none"
      />

      {searching && filtered.excluded.length > 0 && (
        <div className="space-y-1">
          {filtered.excluded.map((param) => (
            <ParamRow
              key={param.name}
              param={param}
              range={usage?.get(param.name)?.range}
              value={values[param.name] ?? 0}
              onChange={(value) => onChange(param.name, value)}
              unused={unused.has(param.name)}
              pin={{
                pinned: pins.has(param.name),
                onToggle: (next) => onTogglePin(param.name, next),
              }}
            />
          ))}
        </div>
      )}

      {searching && total === 0 && filtered.excluded.length === 0 && (
        <p className="text-muted-foreground text-[11px]">
          {t('avatar-lab.params.empty')}
        </p>
      )}

      {filtered.groups.map((group) => {
        const open =
          searching || !(collapsed[group.id] ?? !defaults.has(group.id));
        return (
          <section key={group.id}>
            <button
              type="button"
              aria-expanded={open}
              onClick={() =>
                setCollapsed((prev) => ({
                  ...prev,
                  [group.id]: !prev[group.id],
                }))
              }
              className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1 text-[11px]"
            >
              <span className="w-2 shrink-0">{open ? '▾' : '▸'}</span>
              <span className="truncate">
                {group.labelKey ? t(group.labelKey) : group.label}
              </span>
              <span className="ml-auto shrink-0 tabular-nums opacity-60">
                {group.params.length}
              </span>
            </button>
            {open && (
              <div className="mt-1 grid grid-cols-2 gap-1">
                {group.params.map((param) => (
                  <div
                    key={param.name}
                    className={
                      param.type === 'float' || param.type === 'int'
                        ? 'col-span-2'
                        : ''
                    }
                  >
                    <ParamRow
                      param={param}
                      range={usage?.get(param.name)?.range}
                      value={values[param.name] ?? 0}
                      onChange={(value) => onChange(param.name, value)}
                      unused={unused.has(param.name)}
                      pin={{
                        pinned: pins.has(param.name),
                        onToggle: (next) => onTogglePin(param.name, next),
                      }}
                    />
                  </div>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

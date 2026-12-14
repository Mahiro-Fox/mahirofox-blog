'use client';

import { useMemo, useState } from 'react';
import { useT } from '@/i18n/dictionary-provider';
import {
  filterParams,
  groupParams,
  QUICK_SWITCHES,
  QUICK_TUNERS,
} from '@/lib/avatar-lab/param-groups';
import type { BundleParam } from '@/lib/unity-animator/types';

/** 单个参数控件：bool / trigger 是按钮，int 加减，float 滑杆 */
export function ParamRow({
  param,
  value,
  onChange,
}: {
  param: BundleParam;
  value: number;
  onChange: (value: number) => void;
}) {
  const t = useT();

  if (param.type === 'bool' || param.type === 'trigger') {
    const on = value > 0;
    return (
      <button
        type="button"
        onClick={() => onChange(param.type === 'trigger' ? 1 : on ? 0 : 1)}
        aria-pressed={on}
        className={`flex w-full items-center justify-between gap-1 rounded-md border px-2 py-1 text-[11px] ${
          on ? 'border-foreground/40 bg-muted' : 'border-border hover:bg-muted'
        }`}
      >
        <span className="truncate font-mono">{param.name}</span>
        <span
          className={`shrink-0 ${on ? 'text-emerald-500' : 'text-muted-foreground'}`}
        >
          {param.type === 'trigger'
            ? t(on ? 'avatar-lab.trigger.fired' : 'avatar-lab.trigger.fire')
            : t(on ? 'avatar-lab.bool.on' : 'avatar-lab.bool.off')}
        </span>
      </button>
    );
  }

  if (param.type === 'int') {
    return (
      <div className="border-border flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]">
        <span className="truncate font-mono">{param.name}</span>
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
        <span className="truncate font-mono">{param.name}</span>
        <span className="text-muted-foreground shrink-0 tabular-nums">
          {value.toFixed(2)}
        </span>
      </div>
      <input
        type="range"
        aria-label={param.name}
        min={0}
        max={1}
        step={0.01}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="mt-1 w-full"
      />
    </div>
  );
}

/** 常用换装开关：一排放得下，开 / 关一眼可见 */
export function QuickSwitches({
  params,
  values,
  onChange,
}: {
  params: BundleParam[];
  values: Record<string, number>;
  onChange: (name: string, value: number) => void;
}) {
  const switches = QUICK_SWITCHES.map((name) =>
    params.find((param) => param.name === name)
  ).filter((param): param is BundleParam => Boolean(param));
  const tuners = QUICK_TUNERS.map((name) =>
    params.find((param) => param.name === name)
  ).filter((param): param is BundleParam => Boolean(param));

  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-1">
        {switches.map((param) => {
          const on = (values[param.name] ?? 0) > 0;
          return (
            <button
              key={param.name}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(param.name, on ? 0 : 1)}
              className={`rounded-md border px-2 py-1 font-mono text-[11px] ${
                on
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-600'
                  : 'border-border text-muted-foreground hover:bg-muted'
              }`}
            >
              {param.name.replace(/_ENABLE$/, '')}
            </button>
          );
        })}
      </div>
      {tuners.length > 0 && (
        <div className="grid grid-cols-2 gap-1">
          {tuners.map((param) => (
            <ParamRow
              key={param.name}
              param={param}
              value={values[param.name] ?? 0}
              onChange={(value) => onChange(param.name, value)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 完整参数面板：搜索 + 按前缀分组。
 * 被 `PINNED_PARAMS` 钉住的常用参数不重复出现（常用区 / 手势盘已经有）。
 */
export function ParamPanel({
  params,
  values,
  onChange,
}: {
  params: BundleParam[];
  values: Record<string, number>;
  onChange: (name: string, value: number) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  // 默认只展开手势组，其余折叠；搜索时强制全展开
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({
    cn: true,
    sync: true,
    em: true,
    appearance: true,
    runtime: true,
    other: true,
  });

  const groups = useMemo(() => groupParams(params), [params]);
  const filtered = useMemo(
    () => filterParams(groups, params, query),
    [groups, params, query]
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

      {searching && filtered.pinned.length > 0 && (
        <div className="space-y-1">
          {filtered.pinned.map((param) => (
            <ParamRow
              key={param.name}
              param={param}
              value={values[param.name] ?? 0}
              onChange={(value) => onChange(param.name, value)}
            />
          ))}
        </div>
      )}

      {searching && total === 0 && filtered.pinned.length === 0 && (
        <p className="text-muted-foreground text-[11px]">
          {t('avatar-lab.params.empty')}
        </p>
      )}

      {filtered.groups.map((group) => {
        const open = searching || !collapsed[group.id];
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
              <span className="truncate">{t(group.labelKey)}</span>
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
                      value={values[param.name] ?? 0}
                      onChange={(value) => onChange(param.name, value)}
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

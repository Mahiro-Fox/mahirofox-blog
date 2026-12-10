'use client';

import { ChevronDown, RotateCcw, Smile } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/shadcn-ui/sheet';
import { cn } from '@/utils/utils';
import type { ExpressionPreset } from '../models';

export interface ExpressionLabels {
  open: string;
  title: string;
  description: string;
  presets: string;
  presetsLoading: string;
  clear: string;
  empty: string;
  /** key 为 morph 分组表头原文，如 EYE / EYEBROW / FACE CUSTOM */
  sections: Record<string, string>;
}

interface ExpressionControlsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 模型上的全部 morph 名称，含 -------EYE------- 这类分组表头 */
  names: string[];
  values: Record<string, number>;
  onToggle: (name: string) => void;
  /** 整套表情预设，点击后覆盖当前勾选 */
  presets?: ExpressionPreset[];
  /** 预设仍在解析中（首次打开面板后才开始加载） */
  presetsLoading?: boolean;
  onApplyPreset: (values: Record<string, number>) => void;
  onClear: () => void;
  labels: ExpressionLabels;
}

interface ExpressionGroup {
  key: string;
  title: string;
  names: string[];
}

// 默认展开常用的表情区，睫毛/高光/牙齿这些技术项折叠起来
const DEFAULT_EXPANDED = ['EYE', 'EYEBROW', 'MOUTH', 'EXTRA'];

/** 按 morph 表头把名称切成组；vrc.* 由 VRM expression 管理，_× 是显隐开关，都不列出 */
function groupExpressions(
  names: string[],
  labels: ExpressionLabels
): ExpressionGroup[] {
  const groups: ExpressionGroup[] = [];
  let current: ExpressionGroup | null = null;

  for (const name of names) {
    if (name.startsWith('-------')) {
      const key = name.replace(/-/g, '').trim();
      current = { key, title: labels.sections[key] ?? key, names: [] };
      groups.push(current);
      continue;
    }

    if (name.startsWith('vrc.') || name.endsWith('_×')) continue;

    if (!current) {
      current = { key: 'OTHER', title: labels.sections.OTHER ?? 'OTHER', names: [] };
      groups.push(current);
    }
    current.names.push(name);
  }

  return groups.filter((group) => group.names.length > 0);
}

/** 当前勾选是否与某个预设完全一致 */
function isPresetActive(
  preset: Record<string, number>,
  values: Record<string, number>
) {
  const names = new Set([...Object.keys(preset), ...Object.keys(values)]);
  for (const name of names) {
    if ((preset[name] ?? 0) !== (values[name] ?? 0)) return false;
  }
  return true;
}

export function ExpressionControls({
  open,
  onOpenChange,
  names,
  values,
  onToggle,
  presets = [],
  presetsLoading = false,
  onApplyPreset,
  onClear,
  labels,
}: ExpressionControlsProps) {
  const groups = useMemo(
    () => groupExpressions(names, labels),
    [names, labels]
  );
  // 只记录用户手动切换过的分组，未记录时按默认展开规则走
  const [expandedOverrides, setExpandedOverrides] = useState<
    Record<string, boolean>
  >({});

  const isExpanded = (key: string) =>
    expandedOverrides[key] ?? DEFAULT_EXPANDED.includes(key);

  const toggleSection = (key: string) => {
    setExpandedOverrides((prev) => ({ ...prev, [key]: !isExpanded(key) }));
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        // 遮罩压淡，调表情时还要看得见模型
        overlayClassName="bg-black/20 backdrop-blur-[1px]"
        className="border-border w-full gap-0 p-0 sm:max-w-[368px]"
      >
        <SheetHeader className="border-border gap-1.5 border-b px-5 py-4 pr-12">
          <SheetTitle className="text-foreground flex items-center gap-2 text-sm font-medium">
            <Smile className="text-muted-foreground size-3.5" />
            {labels.title}
          </SheetTitle>
          <SheetDescription className="text-muted-foreground text-xs leading-relaxed">
            {labels.description}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {presets.length > 0 ? (
            <div className="mb-4">
              <p className="text-muted-foreground mb-2 text-[11px] font-medium tracking-[0.12em] uppercase">
                {labels.presets}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((preset) => {
                  const active = isPresetActive(preset.values, values);
                  return (
                    <button
                      key={preset.name}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        active ? onClear() : onApplyPreset(preset.values)
                      }
                      className={cn(
                        'rounded-full border px-2.5 py-1 text-[11px] transition-colors',
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border text-muted-foreground hover:border-foreground/20 hover:bg-accent hover:text-foreground'
                      )}
                    >
                      {preset.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : presetsLoading ? (
            <p className="text-muted-foreground mb-4 text-[11px]">
              {labels.presetsLoading}
            </p>
          ) : null}

          {groups.length === 0 ? (
            <p className="text-muted-foreground text-xs">{labels.empty}</p>
          ) : (
            <div className="flex flex-col gap-3">
              {groups.map((group) => {
                const expanded = isExpanded(group.key);
                return (
                  <section key={group.key}>
                    <button
                      type="button"
                      onClick={() => toggleSection(group.key)}
                      aria-expanded={expanded}
                      className="hover:bg-accent flex w-full items-center justify-between rounded-md px-1.5 py-1.5 transition-colors"
                    >
                      <span className="text-muted-foreground flex items-center gap-1.5 text-[11px] font-medium tracking-[0.12em] uppercase">
                        <ChevronDown
                          className={cn(
                            'size-3 transition-transform',
                            !expanded && '-rotate-90'
                          )}
                        />
                        {group.title}
                      </span>
                      <span className="text-muted-foreground/60 text-[10px] tabular-nums">
                        {group.names.length}
                      </span>
                    </button>

                    {expanded && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {group.names.map((name) => {
                          const active = (values[name] ?? 0) > 0;
                          return (
                            <button
                              key={name}
                              type="button"
                              onClick={() => onToggle(name)}
                              aria-pressed={active}
                              className={cn(
                                'rounded-md border px-2 py-1 font-mono text-[11px] transition-colors',
                                active
                                  ? 'border-primary bg-primary text-primary-foreground'
                                  : 'border-border text-muted-foreground hover:border-foreground/20 hover:bg-accent hover:text-foreground'
                              )}
                            >
                              {name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>

        <div className="border-border border-t px-5 py-3">
          <button
            type="button"
            onClick={onClear}
            className="border-border text-foreground hover:border-foreground/20 hover:bg-accent inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors"
          >
            <RotateCcw className="size-3.5" />
            {labels.clear}
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

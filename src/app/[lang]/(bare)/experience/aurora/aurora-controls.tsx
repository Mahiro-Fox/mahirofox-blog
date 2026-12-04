'use client';

import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/shadcn-ui/sheet';
import { Slider } from '@/components/shadcn-ui/slider';
import { cn } from '@/utils/utils';
import {
  AURORA_PRESETS,
  AURORA_PRESET_IDS,
  type AuroraLabels,
  type AuroraParams,
  type AuroraPresetId,
} from './presets';

/** 预设色块仅用于面板预览，与实际着色器输出是近似对应关系 */
const PRESET_SWATCH: Record<AuroraPresetId, [string, string]> = {
  classic: ['#0f5f3f', '#4ade80'],
  rose: ['#7c2d5f', '#f9a8d4'],
  glacier: ['#1e3a8a', '#7dd3fc'],
  ember: ['#7c2d12', '#fdba74'],
};

interface SliderSpec {
  min: number;
  max: number;
  step: number;
  unit?: string;
}

const HUE_SLIDER: SliderSpec = { min: -2, max: 4, step: 0.05 };
const BRIGHTNESS_SLIDER: SliderSpec = { min: 0.5, max: 4, step: 0.05 };
const SPEED_SLIDER: SliderSpec = { min: 0, max: 8, step: 0.1 };
const STEPS_SLIDER: SliderSpec = { min: 12, max: 64, step: 1 };
const ITERATIONS_SLIDER: SliderSpec = { min: 1, max: 8, step: 1 };

const format = (value: number) =>
  Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));

interface AuroraControlsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  params: AuroraParams;
  /** 当前套用的预设，手动改过颜色/亮度/速度后为 null */
  preset: AuroraPresetId | null;
  onChange: (patch: Partial<AuroraParams>) => void;
  onPreset: (id: AuroraPresetId) => void;
  onReset: () => void;
  labels: AuroraLabels;
}

export function AuroraControls({
  open,
  onOpenChange,
  params,
  preset,
  onChange,
  onPreset,
  onReset,
  labels,
}: AuroraControlsProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        // 遮罩压淡，调参数时还要看得见极光本身
        overlayClassName="bg-black/20 backdrop-blur-[1px]"
        className="border-border w-full gap-0 p-0 sm:max-w-[368px]"
      >
        <SheetHeader className="border-border gap-1.5 border-b px-5 py-4 pr-12">
          <SheetTitle className="text-foreground flex items-center gap-2 text-sm font-medium">
            <SlidersHorizontal className="text-muted-foreground size-3.5" />
            {labels.title}
          </SheetTitle>
          <SheetDescription className="text-muted-foreground text-xs leading-relaxed">
            {labels.description}
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          <Section title={labels.preset} hint={labels.presetHint}>
            <div className="flex flex-col gap-1.5">
              {AURORA_PRESET_IDS.map((id) => {
                const item = AURORA_PRESETS[id];
                const active = preset === id;
                const [from, to] = PRESET_SWATCH[id];
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onPreset(id)}
                    aria-pressed={active}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-lg border px-2.5 py-2 text-left transition-colors',
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border text-foreground hover:border-foreground/20 hover:bg-accent'
                    )}
                  >
                    <span
                      aria-hidden
                      className="ring-border size-6 shrink-0 rounded-md ring-1"
                      style={{
                        background: `linear-gradient(135deg, ${from}, ${to})`,
                      }}
                    />
                    <span className="flex-1 text-[13px] font-medium">
                      {labels.presets[id]}
                    </span>
                    <span
                      className={cn(
                        'text-[11px] tabular-nums',
                        active
                          ? 'text-primary-foreground/60'
                          : 'text-muted-foreground'
                      )}
                    >
                      {format(item.speed)}×
                    </span>
                  </button>
                );
              })}
            </div>
          </Section>

          <Section title={labels.appearance} className="mt-5">
            <div className="flex flex-col gap-4">
              <SliderRow
                label={labels.hueX}
                spec={HUE_SLIDER}
                value={params.hue[0]}
                onChange={(value) =>
                  onChange({ hue: [value, params.hue[1], params.hue[2]] })
                }
              />
              <SliderRow
                label={labels.hueY}
                spec={HUE_SLIDER}
                value={params.hue[1]}
                onChange={(value) =>
                  onChange({ hue: [params.hue[0], value, params.hue[2]] })
                }
              />
              <SliderRow
                label={labels.hueZ}
                spec={HUE_SLIDER}
                value={params.hue[2]}
                onChange={(value) =>
                  onChange({ hue: [params.hue[0], params.hue[1], value] })
                }
              />
              <SliderRow
                label={labels.brightness}
                spec={BRIGHTNESS_SLIDER}
                value={params.brightness}
                onChange={(value) => onChange({ brightness: value })}
              />
              <ToggleRow
                label={labels.hueFlow}
                checked={params.hueFlow}
                onChange={(checked) => onChange({ hueFlow: checked })}
              />
            </div>
          </Section>

          <Section
            title={labels.parameters}
            className="border-border mt-5 border-t pt-5"
          >
            <div className="flex flex-col gap-4">
              <SliderRow
                label={labels.speed}
                spec={SPEED_SLIDER}
                value={params.speed}
                onChange={(value) => onChange({ speed: value })}
              />
              <SliderRow
                label={labels.steps}
                spec={STEPS_SLIDER}
                value={params.steps}
                onChange={(value) => onChange({ steps: value })}
              />
              <SliderRow
                label={labels.iterations}
                spec={ITERATIONS_SLIDER}
                value={params.iterations}
                onChange={(value) => onChange({ iterations: value })}
              />
              <ToggleRow
                label={labels.autoDrift}
                checked={params.autoDrift}
                onChange={(checked) => onChange({ autoDrift: checked })}
              />
              <ToggleRow
                label={labels.paused}
                checked={params.paused}
                onChange={(checked) => onChange({ paused: checked })}
              />
            </div>
          </Section>

          <Section
            title={labels.performance}
            className="border-border mt-5 border-t pt-5"
          >
            <div className="flex flex-col gap-1">
              <ToggleRow
                label={labels.highResolution}
                checked={params.highResolution}
                onChange={(checked) => onChange({ highResolution: checked })}
              />
              <ToggleRow
                label={labels.highFrameRate}
                checked={params.highFrameRate}
                onChange={(checked) => onChange({ highFrameRate: checked })}
              />
            </div>
          </Section>
        </div>

        <div className="border-border border-t px-5 py-3">
          <button
            type="button"
            onClick={onReset}
            className="border-border text-foreground hover:border-foreground/20 hover:bg-accent inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors"
          >
            <RotateCcw className="size-3.5" />
            {labels.reset}
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Section({
  title,
  hint,
  className,
  children,
}: {
  title: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={className}>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h3 className="text-muted-foreground text-[11px] font-medium tracking-[0.12em] uppercase">
          {title}
        </h3>
        {hint ? (
          <span className="text-muted-foreground/60 text-[10px]">{hint}</span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function SliderRow({
  label,
  spec,
  value,
  onChange,
}: {
  label: string;
  spec: SliderSpec;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-foreground text-[13px]">{label}</span>
        <span className="text-muted-foreground text-[11px] tabular-nums">
          {format(value)}
          {spec.unit ?? ''}
        </span>
      </div>
      <Slider
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={[value]}
        onValueChange={([next]) => onChange(next)}
        aria-label={label}
      />
    </div>
  );
}

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-1.5">
      <span className="text-foreground text-[13px]">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors',
          checked ? 'bg-primary' : 'bg-input'
        )}
      >
        <span
          className={cn(
            'bg-background ring-foreground/10 block size-4 rounded-full shadow-sm ring-1 transition-transform duration-200',
            checked ? 'translate-x-4' : 'translate-x-0'
          )}
        />
      </button>
    </div>
  );
}

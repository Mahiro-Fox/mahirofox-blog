'use client';

import {
  Box,
  Boxes,
  Download,
  FileJson,
  HardDrive,
  Orbit,
  Sparkles,
} from 'lucide-react';
import { Progress } from '@/components/shadcn-ui/progress';
import { useT } from '@/i18n/dictionary-provider';
import type { ModelLoadState } from '@/lib/model/loading';

const icons = {
  catalog: Boxes,
  bundle: FileJson,
  download: Download,
  read: HardDrive,
  parse: Box,
  bind: Orbit,
  warmup: Sparkles,
};

function formatSize(bytes: number) {
  return bytes < 1_000_000
    ? `${Math.floor(bytes / 1000)} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function ModelLoading({ state }: { state: ModelLoadState }) {
  const t = useT();
  const Icon = icons[state.stage];
  const label = t(`model.loading.${state.stage}`);
  const percent =
    state.stage === 'download' && state.total
      ? Math.floor((state.received / state.total) * 100)
      : null;

  return (
    <div className="bg-background absolute inset-0 grid place-items-center">
      <div className="flex w-80 max-w-[85%] flex-col items-center gap-4">
        <div className="bg-muted relative grid size-12 place-items-center rounded-full">
          <Icon className="size-5" aria-hidden />
          <span className="border-primary/15 border-t-primary absolute inset-0 rounded-full border-2 motion-safe:animate-spin" />
        </div>
        <div role="status" className="space-y-1 text-center">
          <p className="text-sm font-medium">{label}</p>
          <p className="text-muted-foreground text-xs leading-relaxed">
            {state.stage === 'download' && state.bundlePending
              ? t('model.loading.bundle')
              : t(`model.loading.${state.stage}_hint`)}
          </p>
        </div>
        {state.stage === 'download' && (
          <div className="w-full space-y-2">
            <Progress value={percent} aria-label={label} className="h-1.5" />
            <div className="text-muted-foreground flex justify-between text-xs tabular-nums">
              <span>
                {formatSize(state.received)}
                {state.total !== null && ` / ${formatSize(state.total)}`}
              </span>
              {percent !== null && (
                <span className="text-foreground font-medium">{percent}%</span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

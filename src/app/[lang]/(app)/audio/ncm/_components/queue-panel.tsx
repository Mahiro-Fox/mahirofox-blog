'use client';

import { Archive, Loader2, Play, Trash2, X } from 'lucide-react';
import { Button } from '@/components/shadcn-ui/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/shadcn-ui/card';
import { useT } from '@/i18n/dictionary-provider';
import { formatSize } from '@/utils/utils';

interface QueueSummary {
  total: number;
  pending: number;
  running: number;
  done: number;
  error: number;
  outputBytes: number;
}

interface NcmQueuePanelProps {
  summary: QueueSummary;
  isRunning: boolean;
  isZipping: boolean;
  zipProgress: number;
  onStart: () => void;
  onCancel: () => void;
  onDownloadAll: () => void;
  onClear: () => void;
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-muted/40 rounded-lg p-3">
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

export function NcmQueuePanel({
  summary,
  isRunning,
  isZipping,
  zipProgress,
  onStart,
  onCancel,
  onDownloadAll,
  onClear,
}: NcmQueuePanelProps) {
  const t = useT();
  const readyCount = summary.pending + summary.error;
  const busy = isRunning || isZipping;

  return (
    <Card className="lg:sticky lg:top-24">
      <CardHeader>
        <CardTitle className="text-base">{t('ncm.summary_title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Stat label={t('ncm.summary_pending')} value={readyCount} />
          <Stat label={t('ncm.summary_done')} value={summary.done} />
          <Stat label={t('ncm.summary_error')} value={summary.error} />
          <Stat
            label={t('ncm.summary_output')}
            value={formatSize(summary.outputBytes)}
          />
        </div>

        <div className="space-y-2">
          {busy ? (
            <Button variant="outline" className="w-full" onClick={onCancel}>
              <X className="mr-2 h-4 w-4" />
              {t('ncm.cancel')}
            </Button>
          ) : (
            <Button
              className="w-full"
              disabled={readyCount === 0}
              onClick={onStart}
            >
              <Play className="mr-2 h-4 w-4" />
              {readyCount > 0
                ? t('ncm.start_count', { count: readyCount })
                : t('ncm.start')}
            </Button>
          )}

          <Button
            variant="secondary"
            className="w-full"
            disabled={summary.done === 0 || busy}
            onClick={onDownloadAll}
          >
            {isZipping ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Archive className="mr-2 h-4 w-4" />
            )}
            {t('ncm.download_all', { count: summary.done })}
          </Button>

          <Button
            variant="ghost"
            className="w-full"
            disabled={summary.total === 0 || busy}
            onClick={onClear}
          >
            <Trash2 className="mr-2 h-4 w-4" />
            {t('ncm.clear')}
          </Button>
        </div>

        {isZipping && (
          <div className="space-y-1">
            <div className="bg-muted h-1.5 overflow-hidden rounded-full">
              <div
                className="bg-primary h-full rounded-full transition-[width] duration-200"
                style={{ width: `${Math.round(zipProgress * 100)}%` }}
              />
            </div>
            <p className="text-muted-foreground text-xs">
              {t('ncm.zip_progress', {
                percent: Math.round(zipProgress * 100),
              })}
            </p>
          </div>
        )}

        <p className="text-muted-foreground text-xs leading-relaxed">
          {t('ncm.output_hint')}
        </p>
      </CardContent>
    </Card>
  );
}

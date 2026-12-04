'use client';

import { Download, FileAudio, Loader2, X } from 'lucide-react';
import { Badge } from '@/components/shadcn-ui/badge';
import { Button } from '@/components/shadcn-ui/button';
import { useT } from '@/i18n/dictionary-provider';
import { formatSize } from '@/utils/utils';
import type { NcmItem } from '../_hooks/use-ncm-workspace';

const STAGE_KEYS: Record<string, string> = {
  read: 'ncm.stage_read',
  decrypt: 'ncm.stage_decrypt',
  tags: 'ncm.stage_tags',
  done: 'ncm.stage_done',
};

interface NcmFileListProps {
  items: NcmItem[];
  disabled?: boolean;
  onDownload: (item: NcmItem) => void;
  onRemove: (id: string) => void;
}

export function NcmFileList({
  items,
  disabled = false,
  onDownload,
  onRemove,
}: NcmFileListProps) {
  const t = useT();

  if (items.length === 0) {
    return (
      <div className="text-muted-foreground flex min-h-40 items-center justify-center rounded-lg border border-dashed px-4 text-center text-sm">
        {t('ncm.empty')}
      </div>
    );
  }

  const renderStatus = (item: NcmItem) => {
    if (item.status === 'running') {
      return (
        <Badge variant="secondary" className="gap-1">
          <Loader2 className="h-3 w-3 animate-spin" />
          {t('ncm.running')}
        </Badge>
      );
    }
    if (item.status === 'done') {
      return <Badge variant="secondary">{t('ncm.done')}</Badge>;
    }
    if (item.status === 'error') {
      return <Badge variant="destructive">{t('ncm.error')}</Badge>;
    }
    return <Badge variant="outline">{t('ncm.pending')}</Badge>;
  };

  return (
    <div className="divide-y rounded-lg border">
      {items.map((item) => (
        <div key={item.id} className="flex items-start gap-3 p-3">
          <div className="bg-muted text-muted-foreground mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md">
            <FileAudio className="h-4 w-4" />
          </div>

          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{item.file.name}</p>
                <p className="text-muted-foreground text-xs">
                  {formatSize(item.file.size)}
                  {item.result
                    ? ` → ${item.result.format.toUpperCase()} · ${formatSize(item.result.blob.size)}`
                    : ''}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {renderStatus(item)}
                {item.status === 'done' && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    title={t('ncm.download')}
                    onClick={() => onDownload(item)}
                  >
                    <Download className="h-4 w-4" />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  title={t('ncm.remove')}
                  disabled={disabled || item.status === 'running'}
                  onClick={() => onRemove(item.id)}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>

            {item.status === 'running' && (
              <div className="space-y-1">
                <div className="bg-muted h-1.5 overflow-hidden rounded-full">
                  <div
                    className="bg-primary h-full rounded-full transition-[width] duration-200"
                    style={{ width: `${Math.round(item.progress * 100)}%` }}
                  />
                </div>
                <p className="text-muted-foreground text-xs">
                  {t(STAGE_KEYS[item.stage ?? 'read'] ?? 'ncm.stage_decrypt')}
                  {' · '}
                  {Math.round(item.progress * 100)}%
                </p>
              </div>
            )}

            {item.status === 'error' && item.error && (
              <p className="text-destructive text-xs">{item.error}</p>
            )}

            {item.warnings.length > 0 && (
              <p
                className="text-xs text-amber-600"
                title={item.warnings.join('\n')}
              >
                {t('ncm.warning_count', { count: item.warnings.length })}
              </p>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

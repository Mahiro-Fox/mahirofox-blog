'use client';

import { FileMusic, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/shadcn-ui/badge';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/shadcn-ui/card';
import { useT } from '@/i18n/dictionary-provider';
import { NcmFileList } from './_components/file-list';
import { NcmQueuePanel } from './_components/queue-panel';
import { NcmUploadDropzone } from './_components/upload-dropzone';
import { useNcmWorkspace } from './_hooks/use-ncm-workspace';

export default function NcmClient() {
  const t = useT();
  const {
    items,
    summary,
    isRunning,
    isZipping,
    zipProgress,
    addFiles,
    removeItem,
    clear,
    cancel,
    runQueue,
    downloadItem,
    downloadAll,
  } = useNcmWorkspace();

  const busy = isRunning || isZipping;

  return (
    <div className="min-h-screen">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-primary text-primary-foreground flex h-12 w-12 items-center justify-center rounded-xl shadow-sm">
              <FileMusic className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight">
                {t('ncm.title')}
              </h1>
              <p className="text-muted-foreground mt-0.5 text-sm">
                {t('ncm.subtitle')}
              </p>
            </div>
          </div>

          <Badge variant="outline" className="w-fit gap-1.5 px-3 py-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
            {t('ncm.privacy_notice')}
          </Badge>
        </header>

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <NcmUploadDropzone disabled={busy} onFiles={addFiles} />

            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-base">
                  {t('ncm.queue_title')}
                </CardTitle>
                <Badge variant="outline">{items.length}</Badge>
              </CardHeader>
              <CardContent>
                <NcmFileList
                  items={items}
                  disabled={busy}
                  onDownload={downloadItem}
                  onRemove={removeItem}
                />
              </CardContent>
            </Card>
          </div>

          <NcmQueuePanel
            summary={summary}
            isRunning={isRunning}
            isZipping={isZipping}
            zipProgress={zipProgress}
            onStart={() => void runQueue()}
            onCancel={cancel}
            onDownloadAll={() => void downloadAll()}
            onClear={clear}
          />
        </div>

        <p className="text-muted-foreground mt-6 text-xs leading-relaxed">
          {t('ncm.legal')}
        </p>
      </div>
    </div>
  );
}

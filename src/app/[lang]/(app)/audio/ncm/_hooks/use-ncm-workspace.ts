'use client';

import { toast } from 'sonner';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '@/i18n/dictionary-provider';
import type { NcmFileResult, NcmTaskStage } from '@/lib/audio/ncm/task';
import { uniqueFileName } from '@/lib/audio/ncm/task';
import {
  createNcmWorkerClient,
  type NcmWorkerClient,
} from '@/lib/audio/ncm/worker-client';
import type { WorkerTaskFailure } from '@/lib/worker/client';
import { trackEvent } from '@/utils/tracker';

export const MAX_NCM_FILE_SIZE = 150 * 1024 * 1024;
export const MAX_NCM_BATCH_SIZE = 500 * 1024 * 1024;
export const MAX_NCM_FILES = 20;

export type NcmItemStatus = 'pending' | 'running' | 'done' | 'error';

export interface NcmItem {
  id: string;
  file: File;
  status: NcmItemStatus;
  progress: number;
  stage?: NcmTaskStage;
  result?: NcmFileResult;
  error?: string;
  warnings: string[];
}

const ERROR_KEYS: Record<string, string> = {
  INVALID_NCM: 'ncm.error_invalid',
  TRUNCATED: 'ncm.error_truncated',
  KEY_DECRYPT_FAILED: 'ncm.error_key',
  INVALID_KEY: 'ncm.error_key',
  NO_AUDIO: 'ncm.error_truncated',
  ABORTED: 'ncm.error_aborted',
  WORKER_ERROR: 'ncm.error_worker',
};

export function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function useNcmWorkspace() {
  const t = useT();

  const [items, setItems] = useState<NcmItem[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [isZipping, setIsZipping] = useState(false);
  const [zipProgress, setZipProgress] = useState(0);

  const itemsRef = useRef<NcmItem[]>([]);
  const clientRef = useRef<NcmWorkerClient | null>(null);
  const runningRef = useRef(false);
  const cancelRef = useRef(false);
  const idRef = useRef(0);

  const commit = useCallback((updater: (prev: NcmItem[]) => NcmItem[]) => {
    // 同步维护 ref，保证异步队列里能立即读到最新状态
    const next = updater(itemsRef.current);
    itemsRef.current = next;
    setItems(next);
  }, []);

  const updateItem = useCallback(
    (id: string, patch: Partial<NcmItem>) => {
      commit((prev) =>
        prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
      );
    },
    [commit]
  );

  const getClient = useCallback(() => {
    if (!clientRef.current) {
      clientRef.current = createNcmWorkerClient();
    }
    return clientRef.current;
  }, []);

  useEffect(() => {
    return () => {
      clientRef.current?.terminate();
      clientRef.current = null;
    };
  }, []);

  const addFiles = useCallback(
    (files: File[]) => {
      const existingKeys = new Set(
        itemsRef.current.map(
          (item) =>
            `${item.file.name}:${item.file.size}:${item.file.lastModified}`
        )
      );

      let totalBytes = itemsRef.current.reduce(
        (sum, item) => sum + item.file.size,
        0
      );
      let totalCount = itemsRef.current.length;

      const accepted: NcmItem[] = [];
      let skippedType = 0;
      let skippedSize = 0;
      let skippedBatch = 0;
      let skippedCount = 0;
      let skippedDuplicate = 0;

      for (const file of files) {
        if (!file.name.toLowerCase().endsWith('.ncm')) {
          skippedType += 1;
          continue;
        }
        if (file.size > MAX_NCM_FILE_SIZE) {
          skippedSize += 1;
          continue;
        }

        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (existingKeys.has(key)) {
          skippedDuplicate += 1;
          continue;
        }
        if (totalCount >= MAX_NCM_FILES) {
          skippedCount += 1;
          continue;
        }
        if (totalBytes + file.size > MAX_NCM_BATCH_SIZE) {
          skippedBatch += 1;
          continue;
        }

        existingKeys.add(key);
        totalBytes += file.size;
        totalCount += 1;
        accepted.push({
          id: `ncm-${(idRef.current += 1)}`,
          file,
          status: 'pending',
          progress: 0,
          warnings: [],
        });
      }

      if (accepted.length > 0) {
        commit((prev) => [...prev, ...accepted]);
      }

      if (skippedType > 0) toast.error(t('ncm.error_type'));
      if (skippedSize > 0) {
        toast.error(t('ncm.error_too_large', { size: '150 MB' }));
      }
      if (skippedBatch > 0) {
        toast.error(t('ncm.error_batch_too_large', { size: '500 MB' }));
      }
      if (skippedCount > 0) {
        toast.error(t('ncm.error_too_many', { count: MAX_NCM_FILES }));
      }
      if (skippedDuplicate > 0) toast.error(t('ncm.error_duplicate'));

      if (
        accepted.length === 0 &&
        files.length > 0 &&
        skippedType === files.length
      ) {
        toast.error(t('ncm.no_files'));
      }
    },
    [commit, t]
  );

  const removeItem = useCallback(
    (id: string) => {
      if (runningRef.current) return;
      commit((prev) => prev.filter((item) => item.id !== id));
    },
    [commit]
  );

  const clear = useCallback(() => {
    if (runningRef.current || isZipping) return;
    commit(() => []);
  }, [commit, isZipping]);

  const cancel = useCallback(() => {
    cancelRef.current = true;
    clientRef.current?.terminate();
    clientRef.current = null;
    runningRef.current = false;
    setIsRunning(false);
    setIsZipping(false);
    setZipProgress(0);
  }, []);

  const runQueue = useCallback(async () => {
    if (runningRef.current) return;

    const targets = itemsRef.current.filter(
      (item) => item.status === 'pending' || item.status === 'error'
    );
    if (targets.length === 0) {
      toast.error(t('ncm.no_files'));
      return;
    }

    runningRef.current = true;
    cancelRef.current = false;
    setIsRunning(true);

    const usedNames = new Set(
      itemsRef.current
        .filter((item) => item.result)
        .map((item) => item.result!.fileName)
    );
    const client = getClient();

    for (const target of targets) {
      if (cancelRef.current) break;

      updateItem(target.id, {
        status: 'running',
        progress: 0,
        stage: 'read',
        error: undefined,
        warnings: [],
      });

      try {
        const result = await client.decrypt(target.file, (stage, ratio) => {
          if (stage !== 'zip') {
            updateItem(target.id, { stage, progress: ratio });
          }
        });

        updateItem(target.id, {
          status: 'done',
          progress: 1,
          stage: 'done',
          result: {
            ...result,
            fileName: uniqueFileName(result.fileName, usedNames),
          },
          warnings: result.warnings,
        });
      } catch (error) {
        const failure = error as WorkerTaskFailure;

        if (failure.code === 'ABORTED') {
          updateItem(target.id, {
            status: 'pending',
            progress: 0,
            stage: undefined,
          });
          break;
        }

        updateItem(target.id, {
          status: 'error',
          progress: 0,
          stage: undefined,
          error: t(
            ERROR_KEYS[failure.code ?? 'WORKER_ERROR'] ?? 'ncm.error_unknown'
          ),
        });
      }
    }

    runningRef.current = false;
    setIsRunning(false);
  }, [getClient, t, updateItem]);

  const downloadItem = useCallback((item: NcmItem) => {
    if (!item.result) return;
    triggerDownload(item.result.blob, item.result.fileName);
    trackEvent('ncm-download-success', { fileName: item.result.fileName });
  }, []);

  const downloadAll = useCallback(async () => {
    const doneItems = itemsRef.current.filter(
      (item) => item.status === 'done' && item.result
    );
    if (doneItems.length === 0) {
      toast.error(t('ncm.no_files'));
      return;
    }
    if (isZipping) return;

    setIsZipping(true);
    setZipProgress(0);

    try {
      const blob = await getClient().zip(
        doneItems.map((item) => ({
          name: item.result!.fileName,
          blob: item.result!.blob,
        })),
        (_stage, ratio) => setZipProgress(ratio)
      );
      triggerDownload(blob, 'ncm-files.zip');
    } catch (error) {
      const failure = error as WorkerTaskFailure;
      if (failure.code !== 'ABORTED') {
        toast.error(t('ncm.error_zip'));
      }
      trackEvent('ncm-zip-download-error', { error: String(error) });
    } finally {
      setIsZipping(false);
      setZipProgress(0);
    }
    trackEvent('ncm-zip-download-success', {
      files: doneItems.map((item) => item.result!.fileName),
    });
  }, [getClient, isZipping, t]);

  const summary = useMemo(() => {
    const counts = {
      total: items.length,
      pending: 0,
      running: 0,
      done: 0,
      error: 0,
    };
    let outputBytes = 0;

    for (const item of items) {
      counts[item.status] += 1;
      if (item.result) outputBytes += item.result.blob.size;
    }

    return { ...counts, outputBytes };
  }, [items]);

  return {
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
  };
}

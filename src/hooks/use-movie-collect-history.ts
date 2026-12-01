'use client';

import { useCallback, useEffect, useState } from 'react';
import type { CollectResult } from '@/lib/movies/collect';

/**
 * 采集历史（localStorage）。
 *
 * 采集一次要打全部外部采集源、跑一遍探活，十几秒才出结果；
 * 结果只放在内存里，刷新或切页就没了，想对比「上次那部片的线路」只能重采。
 * 这里把整份 CollectResult 存进 localStorage（数组形式），
 * 顺带记一下这份结果里哪些 draft 已经导入过。
 *
 * 为什么存整份结果而不是只存片名：历史的意义就是「不用重采」——
 * 只存片名的话点开还得再跑一遍全部采集源。
 */

const STORAGE_KEY = 'mahiro:movies:collect-history';
/** 一份结果大约 2–6KB，20 条足够翻查，也不至于把 5MB 的配额吃满 */
const MAX_RECORDS = 20;
/** 写入超配额时的降级条数（只保留最近几条，总比一条都存不下好） */
const FALLBACK_RECORDS = 5;

export interface CollectHistoryRecord {
  id: string;
  /** 当时的搜索条件，点「载入」时回填表单 */
  title: string;
  year: string;
  alt: string;
  createdAt: number;
  result: CollectResult;
  /** 已经导入过的 draft id（导入过的卡片在历史里会标出来） */
  importedIds: string[];
}

function createId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 宽松校验：localStorage 是用户可以手改的，读坏了就当没有 */
function readStorage(): CollectHistoryRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter((item): item is CollectHistoryRecord => {
        if (!item || typeof item !== 'object') return false;
        const record = item as Partial<CollectHistoryRecord>;
        return (
          typeof record.id === 'string' &&
          typeof record.createdAt === 'number' &&
          !!record.result &&
          Array.isArray(record.result.drafts)
        );
      })
      .slice(0, MAX_RECORDS);
  } catch {
    return [];
  }
}

function writeStorage(records: CollectHistoryRecord[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch {
    // 超配额（QuotaExceededError）：砍到最近几条再试一次，别让采集结果直接丢掉
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(records.slice(0, FALLBACK_RECORDS))
      );
    } catch {
      // 私密模式 / 存储被禁用：静默降级成「没有历史」，不影响采集本身
    }
  }
}

/** 同片名 + 年份 + 备用名视为同一次搜索，重采时覆盖旧记录而不是堆两条 */
function recordKey(input: { title: string; year: string; alt: string }) {
  return `${input.title}|${input.year}|${input.alt}`;
}

export function useMovieCollectHistory() {
  const [records, setRecords] = useState<CollectHistoryRecord[]>([]);
  const [ready, setReady] = useState(false);

  // 挂载后才能读 localStorage（SSR 阶段没有这个对象）
  useEffect(() => {
    setRecords(readStorage());
    setReady(true);
  }, []);

  useEffect(() => {
    if (ready) writeStorage(records);
  }, [records, ready]);

  const add = useCallback(
    (input: {
      title: string;
      year: string;
      alt: string;
      result: CollectResult;
    }) => {
      const next: CollectHistoryRecord = {
        id: createId(),
        title: input.title,
        year: input.year,
        alt: input.alt,
        createdAt: Date.now(),
        result: input.result,
        importedIds: [],
      };

      setRecords((prev) =>
        [
          next,
          ...prev.filter((item) => recordKey(item) !== recordKey(input)),
        ].slice(0, MAX_RECORDS)
      );
      return next.id;
    },
    []
  );

  const remove = useCallback((id: string) => {
    setRecords((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const clear = useCallback(() => setRecords([]), []);

  const markImported = useCallback((recordId: string, draftId: string) => {
    setRecords((prev) =>
      prev.map((item) =>
        item.id === recordId && !item.importedIds.includes(draftId)
          ? { ...item, importedIds: [...item.importedIds, draftId] }
          : item
      )
    );
  }, []);

  return { records, ready, add, remove, clear, markImported };
}

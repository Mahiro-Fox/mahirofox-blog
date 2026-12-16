'use client';

import { useRef } from 'react';
import { useT } from '@/i18n/dictionary-provider';

/**
 * 资产区：默认资产 / 本地文件切换。
 * 拖拽落点挂在整页上（壳层负责高亮），这里只提供选择文件的入口与状态。
 */
export function AssetLoader({
  source,
  fileName,
  modelName,
  cached,
  warning,
  compat,
  onFiles,
  onReset,
}: {
  source: 'default' | 'local';
  fileName: string | null;
  modelName?: string | null;
  cached: boolean;
  warning: string | null;
  /** bundle 版本低于运行时（旧导出仍可用，只是缺新字段） */
  compat: { version: number; current: number } | null;
  onFiles: (files: File[]) => void;
  onReset: () => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-[11px]">
          {t('model.assets.title')}
        </span>
        <span className="text-muted-foreground shrink-0 font-mono text-[10px]">
          {source === 'local'
            ? `${t('model.assets.local')}${fileName ? ` · ${fileName}` : ''}`
            : (modelName || t('model.assets.default'))}
          {cached ? ` · ${t('model.assets.cached')}` : ''}
        </span>
      </div>

      <div className="flex gap-1">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="border-border hover:bg-muted flex-1 rounded-md border px-2 py-1 text-[11px]"
        >
          {t('model.assets.pick')}
        </button>
        {source === 'local' && (
          <button
            type="button"
            onClick={onReset}
            className="border-border hover:bg-muted shrink-0 rounded-md border px-2 py-1 text-[11px]"
          >
            {t('model.assets.reset')}
          </button>
        )}
      </div>

      <input
        ref={inputRef}
        type="file"
        multiple
        accept=".json,.vrm,.glb,application/json"
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) onFiles(files);
          // 允许重复选同一个文件（否则改完 bundle 再选不会触发 change）
          event.target.value = '';
        }}
      />

      <p className="text-muted-foreground text-[10px] leading-relaxed">
        {t('model.assets.hint')}
      </p>
      {compat && (
        <p className="text-[10px] leading-relaxed text-amber-600">
          {t('model.assets.compat', {
            version: compat.version,
            current: compat.current,
          })}
        </p>
      )}
      {warning && (
        <p className="text-[10px] leading-relaxed text-amber-600">{warning}</p>
      )}
    </div>
  );
}

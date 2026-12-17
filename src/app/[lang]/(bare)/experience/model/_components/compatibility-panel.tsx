'use client';

import { memo, useMemo, useState } from 'react';
import { Button } from '@/components/shadcn-ui/button';
import { Input } from '@/components/shadcn-ui/input';
import { useT } from '@/i18n/dictionary-provider';
import type {
  CompatibilityReport,
  IssueKind,
} from '@/lib/unity-animator/diagnostics/compatibility';
import { BUILD_METRICS } from '@/lib/unity-animator/types';

function download(report: CompatibilityReport) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = report.avatar + '-compatibility.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const pageSize = 15;
export const CompatibilityPanel = memo(function CompatibilityPanel({
  audit,
}: {
  audit: () => CompatibilityReport;
}) {
  const t = useT();
  const [opened, setOpened] = useState(false);
  const [kind, setKind] = useState<IssueKind>();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  // 只在首次展开时扫描，播放帧和搜索不重建绑定报告。
  const report = useMemo(() => (opened ? audit() : null), [opened, audit]);
  const counts = useMemo(() => {
    const result = new Map<IssueKind, number>();
    for (const item of report?.issues ?? [])
      result.set(item.kind, (result.get(item.kind) ?? 0) + 1);
    return result;
  }, [report]);
  const filtered = useMemo(() => {
    const text = query.trim().toLowerCase();
    return (
      report?.issues.filter(
        (i) =>
          (!kind || kind === i.kind) &&
          (!text ||
            [i.path, i.target, i.clip, ...(i.sources ?? [])]
              .join(' ')
              .toLowerCase()
              .includes(text))
      ) ?? []
    );
  }, [report, kind, query]);
  const build = report?.build;
  return (
    <details
      data-lab="compatibility"
      className="rounded-lg border p-2 text-xs"
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="cursor-pointer font-medium">
        {t('model.audit.title')}
        {report && ' · ' + report.issues.length}
      </summary>
      {report && (
        <div className="mt-2 space-y-2">
          <p className="text-muted-foreground text-[11px]">
            {t('model.audit.hint')}
          </p>
          {build ? (
            <table className="w-full text-right text-[11px] tabular-nums">
              <thead>
                <tr>
                  <th className="text-left">{build.mode}</th>
                  <th>{t('model.audit.before')}</th>
                  <th>{t('model.audit.after')}</th>
                </tr>
              </thead>
              <tbody>
                {BUILD_METRICS.map((k) => (
                  <tr key={k}>
                    <td className="text-left">{t('model.audit.' + k)}</td>
                    <td>{build.before[k]}</td>
                    <td>{build.after[k]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-muted-foreground">
              {t('model.audit.legacy', {
                count: report.stats.unsupportedCurves,
              })}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => download(report)}
          >
            {t('model.audit.download')}
          </Button>
          {report.issues.length === 0 ? (
            <p>{t('model.audit.empty')}</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-1">
                {[...counts].map(([key, n]) => (
                  <Button
                    key={key}
                    type="button"
                    size="sm"
                    variant={key === kind ? 'default' : 'outline'}
                    className="h-6 px-2 text-[11px]"
                    aria-pressed={kind === key}
                    onClick={() => {
                      setPage(0);
                      setKind(kind === key ? undefined : key);
                    }}
                  >
                    {t('model.audit.' + key)} {n}
                  </Button>
                ))}
              </div>
              <Input
                type="search"
                value={query}
                aria-label={t('model.audit.search')}
                placeholder={t('model.audit.search')}
                onChange={(e) => {
                  setPage(0);
                  setQuery(e.target.value);
                }}
              />
              <div className="flex items-center justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!page}
                  onClick={() => setPage(page - 1)}
                >
                  {t('model.audit.prev')}
                </Button>
                <span>
                  {filtered.length ? page + 1 : 0} /{' '}
                  {Math.ceil(filtered.length / pageSize)}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={(page + 1) * pageSize >= filtered.length}
                  onClick={() => setPage(page + 1)}
                >
                  {t('model.audit.next')}
                </Button>
              </div>
              <ol
                className="max-h-72 divide-y overflow-y-auto text-[11px] break-all"
                key={page + '-' + kind + '-' + query}
              >
                {filtered
                  .slice(page * pageSize, (page + 1) * pageSize)
                  .map((item, i) => (
                    <li key={i} className="py-1.5">
                      <div className="text-amber-600 dark:text-amber-400">
                        {t('model.audit.' + item.kind)}
                      </div>
                      <div className="font-mono">
                        {item.path || '/'} → {item.target}
                      </div>
                      {item.clip && <div>{item.clip}</div>}
                      {item.sources?.map((s) => (
                        <div className="text-muted-foreground" key={s}>
                          {s}
                        </div>
                      ))}
                    </li>
                  ))}
              </ol>
            </>
          )}
        </div>
      )}
    </details>
  );
});

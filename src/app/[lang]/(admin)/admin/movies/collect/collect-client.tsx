'use client';

import {
  ChevronDown,
  History,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import Image from 'next/image';
import { toast } from 'sonner';
import { useState } from 'react';
import {
  adminCollectMovieDraft,
  adminImportMovieDraft,
} from '@/actions/admin/movie-actions';
import { AdminPageLayout } from '@/components/admin/admin-page-layout';
import { MovieAgentPanel } from '@/components/admin/movie-agent-panel';
import { MovieSourceStatusBadge } from '@/components/admin/movie-source-status-badge';
import { Button } from '@/components/shadcn-ui/button';
import { Checkbox } from '@/components/shadcn-ui/checkbox';
import { Input } from '@/components/shadcn-ui/input';
import { Link } from '@/components/shared/link';
import { SplitPane } from '@/components/shared/split-pane';
import {
  useMovieCollectHistory,
  type CollectHistoryRecord,
} from '@/hooks/use-movie-collect-history';
import { CMS_SOURCES } from '@/lib/movies/cms-sources';
import type { CollectResult } from '@/lib/movies/collect';
import { cn } from '@/utils/utils';

const STATUS_ORDER: MovieSourceStatus[] = ['ok', 'blocked', 'unknown', 'dead'];

function summarize(sources: MovieDraftSource[]) {
  return STATUS_ORDER.map((status) => ({
    status,
    count: sources.filter((source) => source.status === status).length,
  })).filter((item) => item.count > 0);
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// === 单个候选卡片：id 可改、可勾选是否带上失效线路、一键导入 ===
function DraftCard({
  draft,
  index,
  vocabulary,
  imported,
  onImported,
}: {
  draft: MovieDraft;
  index: number;
  /** 库内标签词表：不在表里的标签会标「新」，提醒人工复核 */
  vocabulary: Set<string>;
  imported: boolean;
  onImported: (draftId: string) => void;
}) {
  const [movieId, setMovieId] = useState(draft.id);
  const [includeDead, setIncludeDead] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importedNote, setImportedNote] = useState<string | null>(null);

  const usable = draft.sources.filter((source) => source.status !== 'dead');
  // Go 的创建接口对 poster / year 是 required：缺了新建必失败，合并到已有影片不受影响
  const missing = [!draft.poster && '海报', !draft.year && '年份'].filter(
    Boolean
  );

  const handleImport = async () => {
    setImporting(true);
    try {
      const result = await adminImportMovieDraft({
        draft,
        id: movieId.trim(),
        includeDead,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }

      const { created, added, total, newTags } = result.data;
      const message = created
        ? `已新建《${draft.title}》，导入 ${added} 条线路`
        : added > 0
          ? `已合并到现有影片，新增 ${added} 条线路（共 ${total} 条）`
          : '该影片已存在，线路没有新增';

      setImportedNote(message);
      onImported(draft.id);
      toast.success(message);
      if (newTags.length > 0) {
        toast.warning(`新增标签：${newTags.join('、')}`, {
          description: '库里原本没有这些标签，导入后筛选下拉会多出它们。',
        });
      }
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-2.5 rounded-lg border p-3">
      <div className="flex gap-3">
        <div className="bg-muted relative h-24 w-16 shrink-0 overflow-hidden rounded">
          {draft.poster ? (
            <Image
              src={draft.poster}
              alt={draft.title}
              fill
              unoptimized
              className="object-cover"
            />
          ) : (
            <div className="text-muted-foreground grid h-full place-items-center text-xs">
              无海报
            </div>
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-muted-foreground shrink-0 text-xs">
              候选 {index + 1}
            </span>
            <h3 className="truncate text-sm font-medium">
              {draft.title} {draft.year && `(${draft.year})`}
            </h3>
            {imported && (
              <span className="text-xs whitespace-nowrap text-emerald-600">
                已导入
              </span>
            )}
          </div>
          <p className="text-muted-foreground truncate text-xs">
            源站片名：{draft.origin.vodName}
            {draft.origin.vodYear && ` · ${draft.origin.vodYear}`} · 匹配分{' '}
            {draft.origin.score} · 来自 {draft.origin.sources.join('、')}
          </p>
          <div className="flex flex-wrap gap-1">
            {draft.tags.map((tag) => {
              const isNew = !vocabulary.has(tag);
              return (
                <span
                  key={tag}
                  title={isNew ? '库内暂无此标签，导入后会新增一个筛选项' : tag}
                  className={cn(
                    'rounded-full px-2 py-0.5 text-xs',
                    isNew
                      ? 'border border-dashed border-amber-500/60 text-amber-600'
                      : 'bg-muted text-muted-foreground'
                  )}
                >
                  {tag}
                  {isNew && <span className="ml-0.5 text-[10px]">新</span>}
                </span>
              );
            })}
          </div>
          {draft.summary && (
            <p className="text-muted-foreground line-clamp-2 text-xs">
              {draft.summary}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1">
          {summarize(draft.sources).map((item) => (
            <MovieSourceStatusBadge key={item.status} status={item.status}>
              {item.count}
            </MovieSourceStatusBadge>
          ))}
        </div>
      </div>

      <div className="max-h-36 space-y-1 overflow-y-auto rounded border p-2">
        {draft.sources.map((source) => (
          <div
            key={source.url}
            className="flex items-center gap-2 text-xs"
            title={source.url}
          >
            <MovieSourceStatusBadge
              status={source.status}
              className="w-14 shrink-0 justify-center"
            />
            <span className="w-36 shrink-0 truncate">{source.name}</span>
            <span className="text-muted-foreground truncate font-mono">
              {source.url}
            </span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="影片 ID"
          value={movieId}
          onChange={(event) => setMovieId(event.target.value)}
          className="h-7 w-52 font-mono text-xs"
        />

        <label className="flex items-center gap-1.5 text-xs">
          <Checkbox
            checked={includeDead}
            onCheckedChange={(checked) => setIncludeDead(checked === true)}
          />
          含失效线路（{draft.sources.length - usable.length}）
        </label>

        <Button
          size="sm"
          onClick={handleImport}
          disabled={importing || !movieId.trim()}
        >
          {importing ? (
            <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
          ) : (
            <Plus className="mr-1 h-3.5 w-3.5" />
          )}
          导入
        </Button>

        {missing.length > 0 && (
          <span className="text-xs text-amber-600">
            缺{missing.join('、')}：新建会被拒绝，合并到已有影片不受影响
          </span>
        )}

        {importedNote && (
          <span className="text-xs text-emerald-600">{importedNote}</span>
        )}
      </div>
    </div>
  );
}

// === 采集历史（localStorage）：载入 / 删除 / 清空 ===
function HistoryPanel({
  records,
  onLoad,
  onRemove,
  onClear,
  activeId,
}: {
  records: CollectHistoryRecord[];
  onLoad: (record: CollectHistoryRecord) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  activeId: string | null;
}) {
  const [open, setOpen] = useState(false);

  return (
    <section className="rounded-lg border">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="text-muted-foreground flex flex-1 items-center gap-1.5 text-xs"
        >
          <History className="h-3.5 w-3.5" />
          采集历史
          <span>{records.length}</span>
          <ChevronDown
            className={cn(
              'h-3.5 w-3.5 transition-transform',
              open && 'rotate-180'
            )}
          />
        </button>
        {open && records.length > 0 && (
          <Button
            size="xs"
            variant="ghost"
            className="text-muted-foreground"
            onClick={onClear}
          >
            清空
          </Button>
        )}
      </div>

      {open && (
        <div className="border-t">
          {records.length === 0 ? (
            <p className="text-muted-foreground px-3 py-3 text-xs">
              还没有记录。采集成功一次就会自动存进浏览器本地。
            </p>
          ) : (
            <ul className="max-h-56 divide-y overflow-y-auto">
              {records.map((record) => (
                <li
                  key={record.id}
                  className={cn(
                    'flex items-center gap-2 px-3 py-1.5 text-xs',
                    record.id === activeId && 'bg-accent/40'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onLoad(record)}
                    className="min-w-0 flex-1 truncate text-left"
                  >
                    <span className="font-medium">{record.title}</span>
                    {record.year && (
                      <span className="text-muted-foreground">
                        {' '}
                        ({record.year})
                      </span>
                    )}
                    <span className="text-muted-foreground">
                      {' '}
                      · {record.result.drafts.length} 候选 ·{' '}
                      {formatTime(record.createdAt)}
                    </span>
                  </button>
                  {record.importedIds.length > 0 && (
                    <span className="shrink-0 text-emerald-600">
                      已导入 {record.importedIds.length}
                    </span>
                  )}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    title="载入这份结果"
                    onClick={() => onLoad(record)}
                  >
                    <RotateCcw />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    title="删除这条记录"
                    onClick={() => onRemove(record.id)}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export default function CollectClient() {
  const [title, setTitle] = useState('');
  const [year, setYear] = useState('');
  const [alt, setAlt] = useState('');
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<CollectResult | null>(null);
  const [activeRecordId, setActiveRecordId] = useState<string | null>(null);
  const { records, add, remove, clear, markImported } =
    useMovieCollectHistory();

  const vocabulary = new Set(result?.tagVocabulary ?? []);

  const handleCollect = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim()) {
      toast.error('请先填片名');
      return;
    }

    setSearching(true);
    try {
      const response = await adminCollectMovieDraft({
        title: title.trim(),
        year: year.trim(),
        alt: alt.trim(),
      });
      if (!response.success) {
        toast.error(response.error);
        return;
      }

      setResult(response.data);
      setActiveRecordId(
        add({
          title: title.trim(),
          year: year.trim(),
          alt: alt.trim(),
          result: response.data,
        })
      );

      if (response.data.drafts.length === 0) {
        toast.warning('没有匹配到候选，试试备用片名或去掉副标题');
      }
    } finally {
      setSearching(false);
    }
  };

  const handleLoad = (record: CollectHistoryRecord) => {
    setTitle(record.title);
    setYear(record.year);
    setAlt(record.alt);
    setResult(record.result);
    setActiveRecordId(record.id);
  };

  const activeRecord = records.find((record) => record.id === activeRecordId);

  return (
    <AdminPageLayout
      title="影视采集"
      description="从公开 CMS 源搜 m3u8 线路，确认后再落库"
      actions={[]}
      primaryActions={[
        <Button key="back" variant="outline" size="sm" asChild>
          <Link href="/admin/movies">返回影视管理</Link>
        </Button>,
      ]}
    >
      <SplitPane
        // 记住上次拖出来的宽度；默认 460 与之前 grid 的右栏宽度一致
        storageKey="mahiro:movies:collect-split"
        defaultRightWidth={460}
        minRightWidth={340}
        minLeftWidth={420}
        left={
          <div className="space-y-3">
            <form
              onSubmit={handleCollect}
              className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2"
            >
              <Search className="text-muted-foreground h-4 w-4 shrink-0" />
              <Input
                aria-label="片名"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="片名 *  例如：星际穿越"
                className="h-8 w-48 text-sm"
              />
              <Input
                aria-label="年份"
                value={year}
                onChange={(event) => setYear(event.target.value)}
                placeholder="年份"
                className="h-8 w-20 text-sm"
              />
              <Input
                aria-label="备用片名"
                value={alt}
                onChange={(event) => setAlt(event.target.value)}
                placeholder="备用片名，逗号分隔（选填）"
                className="h-8 min-w-40 flex-1 text-sm"
              />
              <Button
                type="submit"
                size="sm"
                className="h-8"
                disabled={searching}
              >
                {searching ? (
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="mr-1 h-3.5 w-3.5" />
                )}
                {searching ? '采集中' : '采集'}
              </Button>
            </form>

            {searching && (
              <p className="text-muted-foreground text-xs">
                正在并发搜索 {CMS_SOURCES.length}{' '}
                个采集源、粗筛线路并识别英文片名，约 5-20 秒…
              </p>
            )}

            <HistoryPanel
              records={records}
              activeId={activeRecordId}
              onLoad={handleLoad}
              onRemove={remove}
              onClear={() => {
                if (window.confirm('清空全部采集历史？这个操作不可撤销。')) {
                  clear();
                  setActiveRecordId(null);
                }
              }}
            />

            {result && (
              <div className="space-y-2.5">
                <p className="text-muted-foreground text-xs">
                  命中 {result.drafts.length} 个候选 · 可用源 {result.okSources}
                  /{result.okSources + result.failedSources.length}
                  {result.failedSources.length > 0 &&
                    ` · 失败源：${result.failedSources.join('、')}`}
                </p>

                {result.drafts.length === 0 ? (
                  <div className="text-muted-foreground rounded-lg border border-dashed py-10 text-center text-sm">
                    没有匹配到候选。片名带副标题时容易匹配失败，可以把副标题去掉或填进「备用片名」重试。
                  </div>
                ) : (
                  result.drafts.map((draft, index) => (
                    <DraftCard
                      key={`${activeRecordId ?? 'live'}-${draft.id}-${index}`}
                      draft={draft}
                      index={index}
                      vocabulary={vocabulary}
                      imported={
                        activeRecord?.importedIds.includes(draft.id) ?? false
                      }
                      onImported={(draftId) => {
                        if (activeRecordId)
                          markImported(activeRecordId, draftId);
                      }}
                    />
                  ))
                )}
              </div>
            )}
          </div>
        }
        right={
          // agent 面板：跟屏幕等高并随页面滚动固定在右侧，比原来 620px 的小窗好用
          <div className="h-[520px] min-h-0 xl:sticky xl:top-4 xl:h-[calc(100vh-15rem)]">
            <MovieAgentPanel replayLatest />
          </div>
        }
      />
    </AdminPageLayout>
  );
}

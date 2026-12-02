'use client';

import {
  ChevronLeft,
  ChevronRight,
  Edit,
  Link as LinkIcon,
  Plus,
  Radar,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import { toast } from 'sonner';
import { useEffect, useRef, useState } from 'react';
import {
  adminCreateMovie,
  adminDeleteMovie,
  adminGetMovies,
  adminUpdateMovie,
} from '@/actions/admin/movie-actions';
import {
  AdminPageLayout,
  createAddAction,
  createRefreshAction,
} from '@/components/admin/admin-page-layout';
import { CrudFormDialog } from '@/components/admin/crud-form-dialog';
import { DeleteConfirmDialog } from '@/components/admin/delete-confirm-dialog';
import { MovieSourceStatusBadge } from '@/components/admin/movie-source-status-badge';
import { Button } from '@/components/shadcn-ui/button';
import { Checkbox } from '@/components/shadcn-ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/shadcn-ui/dialog';
import { Input } from '@/components/shadcn-ui/input';
import { Textarea } from '@/components/shadcn-ui/textarea';
import { Link } from '@/components/shared/link';
import { useCrud } from '@/hooks/use-crud';
import { probeHlsSources } from '@/lib/media/hls-probe';
import { formatDate } from '@/utils/utils';

// agent 面板会带上 useChat + streamdown，只有打开「询问 agent」时才需要加载
const MovieAgentPanel = dynamic(
  () =>
    import('@/components/admin/movie-agent-panel').then(
      (module) => module.MovieAgentPanel
    ),
  {
    ssr: false,
    loading: () => (
      <div className="text-muted-foreground grid h-full place-items-center text-sm">
        加载 agent…
      </div>
    ),
  }
);

type MovieCreateInput = Omit<Movie, 'created_at' | 'updated_at'>;
type MovieUpdateInput = Partial<
  Omit<Movie, 'id' | 'created_at' | 'updated_at'>
>;

type SourceDraft = MovieSource & { _key: string };
const createSourceDraft = (): SourceDraft => ({
  _key: crypto.randomUUID(),
  name: '',
  url: '',
});

// === 线路检测统计（浏览器实测结果，仅内存态：刷新即失效） ===
type ProbeSummary = {
  ok: number;
  blocked: number;
  dead: number;
  unknown: number;
  total: number;
};

// === 影视列表 ===
function MoviesList({
  movies,
  loading,
  selected,
  onToggleSelect,
  probeSummary,
  onEdit,
  onDelete,
  emptyText = '暂无影视收藏，点击"添加影视"开始添加',
}: {
  movies: Movie[];
  loading: boolean;
  selected: Set<string>;
  onToggleSelect: (id: string) => void;
  probeSummary: Record<string, ProbeSummary>;
  onEdit: (movie: Movie) => void;
  onDelete: (movie: Movie) => void;
  emptyText?: string;
}) {
  return (
    <div className="space-y-4 overflow-auto">
      {loading ? (
        <div className="text-muted-foreground py-8 text-center">加载中...</div>
      ) : movies.length === 0 ? (
        <div className="text-muted-foreground py-8 text-center">
          {emptyText}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {movies.map((movie) => {
            const summary = probeSummary[movie.id];
            return (
              <div
                key={movie.id}
                className="hover:bg-accent/50 space-y-3 rounded-lg border p-4 transition-colors"
              >
                <div className="flex items-start justify-between gap-3">
                  <Checkbox
                    className="mt-1"
                    checked={selected.has(movie.id)}
                    onCheckedChange={() => onToggleSelect(movie.id)}
                    aria-label={`选择 ${movie.title}`}
                  />
                  <div className="relative h-24 w-16 flex-shrink-0 overflow-hidden rounded">
                    <Image
                      src={movie.poster}
                      alt={movie.title}
                      fill
                      unoptimized
                      className="object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <h3 className="truncate font-medium">{movie.title}</h3>
                    <div className="text-muted-foreground flex items-center gap-2 text-sm">
                      <span>{movie.year}</span>
                      <span>·</span>
                      <span>{movie.sources.length} 条线路</span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {movie.tags.slice(0, 3).map((tag) => (
                        <span
                          key={tag}
                          className="text-muted-foreground bg-muted rounded-full px-2 py-1 text-xs"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {summary && (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-muted-foreground text-xs">
                      检测 {summary.total} 条
                    </span>
                    {(
                      [
                        ['ok', summary.ok],
                        ['blocked', summary.blocked],
                        ['dead', summary.dead],
                        ['unknown', summary.unknown],
                      ] as const
                    )
                      .filter(([, count]) => count > 0)
                      .map(([status, count]) => (
                        <MovieSourceStatusBadge key={status} status={status}>
                          {count}
                        </MovieSourceStatusBadge>
                      ))}
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground text-xs">
                    添加于 {formatDate(movie.created_at)}
                  </span>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="sm">
                      <Link
                        href={`/movies/${movie.id}`}
                        className="text-muted-foreground hover:underline"
                        target="_blank"
                      >
                        <LinkIcon className="h-4 w-4" />
                      </Link>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onEdit(movie)}
                    >
                      <Edit className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onDelete(movie)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// === 表单对话框（添加/编辑影视） ===
function MoviesFormDialog({
  open,
  onOpenChange,
  editMode,
  isSubmitting,
  id,
  setId,
  title,
  setTitle,
  poster,
  setPoster,
  year,
  setYear,
  tags,
  setTags,
  summary,
  setSummary,
  sources,
  addSource,
  removeSource,
  updateSource,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editMode: 'create' | 'edit';
  isSubmitting: boolean;
  id: string;
  setId: (value: string) => void;
  title: string;
  setTitle: (value: string) => void;
  poster: string;
  setPoster: (value: string) => void;
  year: string;
  setYear: (value: string) => void;
  tags: string;
  setTags: (value: string) => void;
  summary: string;
  setSummary: (value: string) => void;
  sources: SourceDraft[];
  addSource: () => void;
  removeSource: (index: number) => void;
  updateSource: (index: number, field: 'name' | 'url', value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
}) {
  return (
    <CrudFormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={editMode === 'create' ? '添加影视' : '编辑影视'}
      description="添加或编辑私人影视收藏"
      onSubmit={onSubmit}
      isSubmitting={isSubmitting}
      submitLabel={editMode === 'create' ? '添加' : '保存'}
    >
      <div className="space-y-4">
        <div>
          <label htmlFor="movie-id" className="mb-2 block text-sm font-medium">
            ID *
          </label>
          <Input
            id="movie-id"
            value={id}
            onChange={(e) => setId(e.target.value)}
            placeholder="输入唯一ID，用于URL，例如：movie-title-2024"
            required
            disabled={editMode !== 'create'}
          />
          <p className="text-muted-foreground mt-1 text-xs">
            唯一标识符，用于访问URL，创建后不可修改
          </p>
        </div>

        <div>
          <label
            htmlFor="movie-title"
            className="mb-2 block text-sm font-medium"
          >
            标题 *
          </label>
          <Input
            id="movie-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="输入电影/剧集标题"
            required
          />
        </div>

        <div>
          <label
            htmlFor="movie-poster"
            className="mb-2 block text-sm font-medium"
          >
            海报 URL *
          </label>
          <Input
            id="movie-poster"
            value={poster}
            onChange={(e) => setPoster(e.target.value)}
            placeholder="输入海报图片 URL"
            required
          />
        </div>

        <div>
          <label
            htmlFor="movie-year"
            className="mb-2 block text-sm font-medium"
          >
            年份 *
          </label>
          <Input
            id="movie-year"
            value={year}
            onChange={(e) => setYear(e.target.value)}
            placeholder="输入上映年份"
            required
          />
        </div>

        <div>
          <label
            htmlFor="movie-tags"
            className="mb-2 block text-sm font-medium"
          >
            标签
          </label>
          <Input
            id="movie-tags"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder="输入标签，多个标签用逗号分隔"
          />
          <p className="text-muted-foreground mt-1 text-xs">
            例如：科幻, 动作, 2024
          </p>
        </div>

        <div>
          <label
            htmlFor="movie-summary"
            className="mb-2 block text-sm font-medium"
          >
            简介
          </label>
          <Textarea
            id="movie-summary"
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="输入影视简介"
            rows={3}
          />
        </div>

        <div>
          <span className="mb-2 block text-sm font-medium">播放源链接</span>
          <div className="space-y-3">
            {sources.map((source, index) => (
              <div key={source._key} className="flex items-start gap-2">
                <div className="grid flex-1 grid-cols-2 gap-2">
                  <Input
                    value={source.name}
                    onChange={(e) =>
                      updateSource(index, 'name', e.target.value)
                    }
                    placeholder="线路名称"
                  />
                  <Input
                    value={source.url}
                    onChange={(e) => updateSource(index, 'url', e.target.value)}
                    placeholder="播放链接"
                  />
                </div>
                {sources.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => removeSource(index)}
                    className="h-10 w-10 shrink-0"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={addSource}
                    className="h-10 w-10 shrink-0"
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
            {sources.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={addSource}
                className="w-full"
              >
                <Plus className="mr-1 h-4 w-4" />
                添加线路
              </Button>
            )}
          </div>
        </div>
      </div>
    </CrudFormDialog>
  );
}

// === 删除确认对话框 ===
function MoviesDeleteDialog({
  open,
  onOpenChange,
  selectedMovie,
  onConfirm,
  isDeleting,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedMovie: Movie | null;
  onConfirm: () => void;
  isDeleting: boolean;
}) {
  return (
    <DeleteConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="确认删除"
      description={
        <>确定要删除电影 "{selectedMovie?.title}" 吗？此操作不可恢复。</>
      }
      onConfirm={onConfirm}
      isDeleting={isDeleting}
    />
  );
}

export default function MoviesClient({
  initialPage,
  pageSize,
}: {
  initialPage: MoviePage;
  pageSize: number;
}) {
  const [pageMeta, setPageMeta] = useState({
    currentPage: initialPage.currentPage || 1,
    totalPages: initialPage.totalPages,
    totalItems: initialPage.totalItems,
  });
  const [searchInput, setSearchInput] = useState('');
  const [searchKeyword, setSearchKeyword] = useState('');
  const listQueryRef = useRef({
    page: initialPage.currentPage || 1,
    search: '',
  });

  // === useCrud：注意 adminUpdateMovie 签名是 (obj)，适配为 (id, input) ===
  const crud = useCrud<Movie, MovieCreateInput, MovieUpdateInput>({
    getList: async () => {
      const result = await adminGetMovies({
        page: listQueryRef.current.page,
        pageSize,
        search: listQueryRef.current.search || undefined,
      });
      if (!result.success) throw new Error(result.error);
      setPageMeta({
        currentPage: result.data.currentPage,
        totalPages: result.data.totalPages,
        totalItems: result.data.totalItems,
      });
      return { success: true, data: result.data.items };
    },
    create: adminCreateMovie,
    update: (id, input) => adminUpdateMovie({ id, ...input }),
    delete: adminDeleteMovie,
    idField: 'id',
    initialData: initialPage.items,
    createSuccessMessage: '影视添加成功',
    updateSuccessMessage: '影视更新成功',
    deleteSuccessMessage: '影视删除成功',
  });

  const {
    items: movies,
    loading,
    isSubmitting,
    selectedItem: selectedMovie,
    isCreateDialogOpen,
    isEditDialogOpen,
    isDeleteDialogOpen,
    editMode,
    fetchItems,
    createItem,
    updateItem,
    deleteItem,
    openCreateDialog,
    openEditDialog,
    openDeleteDialog,
    closeDialogs,
    setIsDeleteDialogOpen,
  } = crud;

  // fetchItems 每次渲染都会变；用 ref 让防抖回调始终拿到最新实现
  const fetchItemsRef = useRef(fetchItems);
  fetchItemsRef.current = fetchItems;

  // 搜索防抖：停止输入 300ms 后回到第一页；关键词没变不重复请求
  useEffect(() => {
    const timer = setTimeout(() => {
      const keyword = searchInput.trim();
      if (keyword === searchKeyword) return;

      setSearchKeyword(keyword);
      listQueryRef.current = { page: 1, search: keyword };
      setPageMeta((prev) => ({ ...prev, currentPage: 1 }));
      setSelected(new Set());
      void fetchItemsRef.current();
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput, searchKeyword]);

  const goToPage = (next: number) => {
    const maxPage = Math.max(1, pageMeta.totalPages);
    const page = Math.min(Math.max(1, next), maxPage);
    if (page === pageMeta.currentPage) return;

    listQueryRef.current = { ...listQueryRef.current, page };
    setPageMeta((prev) => ({ ...prev, currentPage: page }));
    setSelected(new Set());
    void fetchItemsRef.current();
  };

  // === 表单状态（页面独有） ===
  const [id, setId] = useState('');
  const [title, setTitle] = useState('');
  const [poster, setPoster] = useState('');
  const [year, setYear] = useState('');
  const [tags, setTags] = useState('');
  const [summary, setSummary] = useState('');
  const [sources, setSources] = useState<SourceDraft[]>(() => [
    createSourceDraft(),
  ]);

  // 编辑模式下回填表单
  useEffect(() => {
    if (isEditDialogOpen && selectedMovie) {
      setId(selectedMovie.id);
      setTitle(selectedMovie.title);
      setPoster(selectedMovie.poster);
      setYear(selectedMovie.year);
      setTags(selectedMovie.tags.join(', '));
      setSummary(selectedMovie.summary);
      setSources(
        selectedMovie.sources.length > 0
          ? selectedMovie.sources.map((s) => ({
              ...s,
              _key: crypto.randomUUID(),
            }))
          : [createSourceDraft()]
      );
    }
  }, [isEditDialogOpen, selectedMovie]);

  // 创建模式下清空表单（render 期守卫：打开瞬间同步重置，避免用户先看到旧值）
  const [prevCreateOpen, setPrevCreateOpen] = useState(false);
  if (isCreateDialogOpen && !prevCreateOpen) {
    setPrevCreateOpen(true);
    setId('');
    setTitle('');
    setPoster('');
    setYear('');
    setTags('');
    setSummary('');
    setSources([createSourceDraft()]);
  }
  if (!isCreateDialogOpen && prevCreateOpen) {
    setPrevCreateOpen(false);
  }

  // create / edit 对话框合并
  const isFormDialogOpen = isCreateDialogOpen || isEditDialogOpen;
  const handleFormDialogOpenChange = (open: boolean) => {
    if (!open) closeDialogs();
  };

  // === sources 动态增减（页面逻辑） ===
  const addSource = () => setSources([...sources, createSourceDraft()]);
  const removeSource = (index: number) => {
    if (sources.length <= 1) return;
    const newSources = [...sources];
    newSources.splice(index, 1);
    setSources(newSources);
  };
  const updateSource = (
    index: number,
    field: 'name' | 'url',
    value: string
  ) => {
    const newSources = [...sources];
    newSources[index][field] = value;
    setSources(newSources);
  };

  // === 保存 ===
  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const filteredSources = sources
      .filter((s) => s.name.trim() || s.url.trim())
      .map((s) => ({ name: s.name, url: s.url }));
    const tagList = tags
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t);

    if (editMode === 'create') {
      await createItem({
        id,
        title,
        poster,
        year,
        tags: tagList,
        summary,
        sources: filteredSources,
      });
    } else {
      if (!selectedMovie) return;
      await updateItem(selectedMovie.id, {
        title,
        poster,
        year,
        tags: tagList,
        summary,
        sources: filteredSources,
      });
    }
  };

  // === 多选 / 批量检测 / 询问 agent ===
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [probing, setProbing] = useState(false);
  const [probeSummary, setProbeSummary] = useState<
    Record<string, ProbeSummary>
  >({});
  /** url → 状态，供「询问 agent」时点出具体是哪几条线路的问题 */
  const [probeStatus, setProbeStatus] = useState<
    Record<string, MovieSourceStatus>
  >({});
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentPrompt, setAgentPrompt] = useState('');
  // 每次「询问 agent」递增：同一批影片再问一次时强制重挂面板，避免 prompt 相同不重发
  const [agentSession, setAgentSession] = useState(0);

  const allSelected = movies.length > 0 && selected.size === movies.length;

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelected(allSelected ? new Set() : new Set(movies.map((m) => m.id)));
  };

  // 批量检测必须在浏览器里跑：服务端探测对这批 CDN 有 25% 误判。
  // 结果只放内存（hls-probe 内部另有 30 分钟 localStorage 缓存兜底）。
  const handleBatchProbe = async () => {
    const picked = movies.filter((movie) => selected.has(movie.id));
    const urls = Array.from(
      new Set(picked.flatMap((movie) => movie.sources.map((s) => s.url)))
    );
    if (urls.length === 0) {
      toast.error('选中的影片没有线路');
      return;
    }

    setProbing(true);
    try {
      const results = await probeHlsSources(urls);
      const statuses: Record<string, MovieSourceStatus> = {};
      for (const url of urls) {
        statuses[url] = results[url]?.status ?? 'unknown';
      }
      setProbeStatus((prev) => ({ ...prev, ...statuses }));

      const next: Record<string, ProbeSummary> = {};
      for (const movie of picked) {
        const summary: ProbeSummary = {
          ok: 0,
          blocked: 0,
          dead: 0,
          unknown: 0,
          total: movie.sources.length,
        };
        for (const source of movie.sources) {
          const status = results[source.url]?.status ?? 'unknown';
          summary[status] += 1;
        }
        next[movie.id] = summary;
      }
      setProbeSummary((prev) => ({ ...prev, ...next }));

      const dead = Object.values(next).reduce((sum, s) => sum + s.dead, 0);
      toast.success(
        `检测完成：${urls.length} 条线路${dead > 0 ? `，${dead} 条失效` : '，全部可用'}`
      );
    } catch (error) {
      console.error('批量检测失败', error);
      toast.error('批量检测失败');
    } finally {
      setProbing(false);
    }
  };

  // 把「哪部片、哪几条线路死了」拼成一段可读的提示词，填进 agent 输入框（不自动发送）
  const handleAskAgent = () => {
    const picked = movies.filter((movie) => selected.has(movie.id));
    if (picked.length === 0) return;

    const lines = picked.map((movie) => {
      const summary = probeSummary[movie.id];
      const bad = movie.sources
        .filter((source) => {
          const status = probeStatus[source.url];
          return status === 'dead' || status === 'blocked';
        })
        .slice(0, 6)
        .map((source) => `${source.name}（${probeStatus[source.url]}）`);

      const head = summary
        ? `- 《${movie.title}》(${movie.year})：共 ${summary.total} 条，可用 ${summary.ok}、受限 ${summary.blocked}、失效 ${summary.dead}、未知 ${summary.unknown}`
        : `- 《${movie.title}》(${movie.year})：共 ${movie.sources.length} 条（还没检测）`;

      return bad.length > 0
        ? `${head}\n  有问题的线路：${bad.join('、')}`
        : head;
    });

    setAgentPrompt(
      [
        '我在后台对下面这些影片做了线路检测（浏览器实测），结果如下：',
        ...lines,
        '',
        '帮我确认有没有更稳的片源：片名和年份必须对得上，注意续集别串' +
          '（比如「移动迷宫」和「移动迷宫2」是两部）；优先给我可用线路多的采集源，并说明你判断的依据。',
      ].join('\n')
    );
    setAgentSession((value) => value + 1);
    setAgentOpen(true);
  };

  return (
    <>
      <AdminPageLayout
        title="影视管理"
        description={`共 ${pageMeta.totalItems} 部影视 · 第 ${pageMeta.currentPage} / ${Math.max(1, pageMeta.totalPages)} 页${searchKeyword ? ` · 搜索“${searchKeyword}”` : ''}`}
        actions={[
          createRefreshAction(fetchItems, loading),
          createAddAction(openCreateDialog, '添加影视'),
        ]}
        primaryActions={[
          <div key="search" className="relative w-56">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
            <Input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="搜索片名 / 简介"
              aria-label="搜索影视"
              className="h-8 pr-9 pl-9"
            />
            {searchInput && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="清空搜索"
                className="absolute top-1/2 right-1 h-7 w-7 -translate-y-1/2"
                onClick={() => setSearchInput('')}
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>,
          <Button key="collect" size="sm" variant="outline" asChild>
            <Link href="/admin/movies/collect">
              <Sparkles className="mr-1 h-4 w-4" />
              agent 采集
            </Link>
          </Button>,
        ]}
      >
        <div className="flex flex-col">
          {/* 多选工具条 */}
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border p-3">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={allSelected}
                onCheckedChange={toggleSelectAll}
              />
              已选 {selected.size} / 本页 {movies.length}
            </label>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={handleBatchProbe}
                disabled={probing || selected.size === 0}
              >
                {probing ? (
                  <Radar className="mr-1 h-4 w-4 animate-pulse" />
                ) : (
                  <Radar className="mr-1 h-4 w-4" />
                )}
                {probing ? '检测中…' : '检测选中线路'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={handleAskAgent}
                disabled={selected.size === 0}
              >
                <Sparkles className="mr-1 h-4 w-4" />
                询问 agent
              </Button>
            </div>
          </div>

          {/* 影视列表 */}
          <MoviesList
            movies={movies}
            loading={loading}
            selected={selected}
            onToggleSelect={toggleSelect}
            probeSummary={probeSummary}
            onEdit={openEditDialog}
            onDelete={openDeleteDialog}
            emptyText={
              searchKeyword
                ? '没有匹配的影视，换个关键词试试'
                : '暂无影视收藏，点击"添加影视"开始添加'
            }
          />

          <div className="flex items-center justify-between pt-4">
            <span className="text-muted-foreground text-sm">
              共 {pageMeta.totalItems} 部 · 第 {pageMeta.currentPage} /{' '}
              {Math.max(1, pageMeta.totalPages)} 页
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={pageMeta.currentPage <= 1 || loading}
                onClick={() => goToPage(pageMeta.currentPage - 1)}
              >
                <ChevronLeft className="mr-1 h-4 w-4" />
                上一页
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  pageMeta.currentPage >= Math.max(1, pageMeta.totalPages) ||
                  loading
                }
                onClick={() => goToPage(pageMeta.currentPage + 1)}
              >
                下一页
                <ChevronRight className="ml-1 h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      </AdminPageLayout>

      {/* 询问 agent（检测结果 + 替代源建议） */}
      <Dialog open={agentOpen} onOpenChange={setAgentOpen}>
        <DialogContent className="flex h-[70vh] max-w-3xl flex-col">
          <DialogHeader>
            <DialogTitle>询问采集 agent</DialogTitle>
            <DialogDescription>
              检测结果已填入输入框，确认或补充后手动发送；agent
              只读采集源，不会改库。
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1">
            <MovieAgentPanel key={agentSession} draftPrompt={agentPrompt} />
          </div>
        </DialogContent>
      </Dialog>

      {/* 表单对话框 */}
      <MoviesFormDialog
        open={isFormDialogOpen}
        onOpenChange={handleFormDialogOpenChange}
        editMode={editMode}
        isSubmitting={isSubmitting}
        id={id}
        setId={setId}
        title={title}
        setTitle={setTitle}
        poster={poster}
        setPoster={setPoster}
        year={year}
        setYear={setYear}
        tags={tags}
        setTags={setTags}
        summary={summary}
        setSummary={setSummary}
        sources={sources}
        addSource={addSource}
        removeSource={removeSource}
        updateSource={updateSource}
        onSubmit={handleSave}
      />

      {/* 删除确认对话框 */}
      <MoviesDeleteDialog
        open={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
        selectedMovie={selectedMovie}
        onConfirm={deleteItem}
        isDeleting={isSubmitting}
      />
    </>
  );
}

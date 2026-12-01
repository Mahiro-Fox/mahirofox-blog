type MovieSource = {
  name: string;
  url: string;
};

type Movie = {
  id: string;
  title: string;
  poster: string;
  year: string;
  tags: string[];
  summary: string;
  created_at: string;
  updated_at: string;
  sources: MovieSource[];
};

/** 影视列表分页结果（Go 侧计算，形状对齐 PaginationResult） */
type MoviePage = {
  items: Movie[];
  currentPage: number;
  totalPages: number;
  totalItems: number;
  /** 库内标签全集，供筛选下拉使用 */
  tags: string[];
};

/** 线路探活状态：可用 / 受限（403 等，不是内容没了）/ 失效 / 未知（不拦用户） */
type MovieSourceStatus = 'ok' | 'blocked' | 'dead' | 'unknown';

/** 采集候选线路：多带一个服务端粗筛结果与来源站名 */
type MovieDraftSource = MovieSource & {
  /** 采集源站名称（"非凡资源"），导入时拼成"线路 N · 非凡资源" */
  source: string;
  /** 服务端探活结果；只是粗筛，前台仍以浏览器判定为准 */
  status: MovieSourceStatus;
  code?: number;
  ms: number;
};

/**
 * 后台采集候选：一个「片名版本」= 一个 draft（多个采集源的同名片源已合并）。
 * 导入时按 id 落库：不存在则新建，已存在则把线路并进去（按 url 去重）。
 */
type MovieDraft = {
  /** 建议 id（转 slug 后不足 3 个字母时用 movie-年份-hash），后台可改 */
  id: string;
  title: string;
  year: string;
  poster: string;
  summary: string;
  tags: string[];
  sources: MovieDraftSource[];
  /** 命中信息，用于后台展示"这条候选来自哪个源、原始片名叫什么" */
  origin: {
    vodName: string;
    vodYear: string;
    score: number;
    /** 命中该片的采集源名称 */
    sources: string[];
  };
};

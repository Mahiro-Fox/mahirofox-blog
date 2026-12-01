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

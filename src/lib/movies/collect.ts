/**
 * 影视采集：按片名打公开 CMS 接口，匹配 → 合并 → 粗筛探活，产出可导入的 draft。
 *
 * 流程（命令行 `scripts/movies.ts` 也复用这一套，避免两套判定）：
 * 1. 用片名（+ 备用片名）并发搜索所有采集源；
 * 2. 片名归一化后做「相近度 + 年份 ±1」匹配，宁可漏采不可错配
 *    （之前年份 ±1 无限定导致「移动迷宫2」的线路被塞进「移动迷宫」）；
 * 3. 同名条目跨源合并，按 url 去重，只保留 m3u8；
 * 4. 服务端粗筛探活（前台仍以浏览器三态为准）。
 *
 * 这里只产出 draft，不落库：落库由后台 action 在用户确认后执行。
 */

import { createHash } from 'node:crypto';
import { mapLimit } from '@/lib/shared/async';
import { CMS_SOURCES } from './cms-sources';
import { probeHlsUrls } from './probe';
import { canonicalizeTags, splitTagText } from './tags';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SEARCH_TIMEOUT_MS = 12_000;
const SEARCH_CONCURRENCY = 6;
/** 最多返回几个候片版本（每条是一组同名片源的合并结果） */
const MAX_DRAFTS = 4;
/** 每个 draft 最多粗筛几条线路 */
const MAX_PROBE_PER_DRAFT = 6;
/** 年份容忍：不同地区上映年可能差一年 */
const YEAR_TOLERANCE = 1;

/** 出现在片名里就排除：这些不是正片 */
const DENY_WORDS = ['解说', '预告', '花絮', '解析', '混剪', '速看', '影评'];

/** 片名里的噪音：清晰度、语言版本等，不参与匹配 */
const NOISE_WORDS = [
  'HD国语',
  'HD粤语',
  'HD中字',
  '蓝光',
  '高清',
  '超清',
  '正片',
  '完整版',
  '国语版',
  '粤语版',
  '原声版',
  '普通话',
  '中文字幕',
  '双语',
  'TC',
  'HD',
  'BD',
  '4K',
];

const PUNCT_RE = /[《》【】[\]（）()\s·:：\-—_/、,，.。!！?？]/g;
const HTML_TAG_RE = /<[^>]+>/g;

/** 一个采集源返回的原始条目（字段名沿用苹果 CMS 的 vod_*） */
interface CmsRawItem {
  vod_name?: string;
  vod_year?: string | number;
  vod_pic?: string;
  vod_content?: string;
  vod_class?: string;
  type_name?: string;
  vod_play_url?: string;
}

interface CmsItem {
  source: string;
  name: string;
  year: string;
  poster: string;
  summary: string;
  category: string;
  lines: MovieSource[];
}

export interface CollectInput {
  title: string;
  year?: string;
  /** 备用片名 / 台译港译名，匹配时任一命中即可 */
  alt?: string[];
  /**
   * 库内标签词表。采集时就把源站分类映射到规范标签，
   * 后台看到的 chips 和最终写库的内容才是一致的。
   */
  tagVocabulary?: string[];
}

export interface CollectResult {
  drafts: MovieDraft[];
  /** 成功返回结果的采集源数量 */
  okSources: number;
  /** 搜索失败的采集源名称 */
  failedSources: string[];
  /** 本次归一化所用的库内标签词表（供后台标出「新标签」） */
  tagVocabulary: string[];
}

/** 片名归一化：去标点、去清晰度噪音、转大写，用于匹配比较 */
export function normalizeTitle(raw: string): string {
  let text = (raw ?? '').replace(PUNCT_RE, '');
  for (const word of NOISE_WORDS) {
    text = text.split(word).join('');
  }
  return text.toUpperCase();
}

/**
 * 抽取可播放线路：`$$$` 分组内按 `#` 分集，每集是 `名称$地址`。
 * 只保留 m3u8——mp4 / 其他格式一律丢弃（前台播放器只接 HLS）。
 */
export function parsePlayUrls(raw: string): MovieSource[] {
  const lines: MovieSource[] = [];
  for (const group of (raw ?? '').split('$$$')) {
    for (const episode of group.split('#')) {
      const divider = episode.lastIndexOf('$');
      if (divider < 0) continue;
      const name = episode.slice(0, divider).trim();
      const url = episode.slice(divider + 1).trim();
      if (!/^https?:\/\//i.test(url)) continue;
      if (!url.toLowerCase().includes('.m3u8')) continue;
      lines.push({ name, url });
    }
  }
  return lines;
}

/**
 * 版本标记：出现在片名尾部时不影响"是不是同一部片"
 * （源站习惯写「星际穿越(普通话版)」「X 蓝光」）。
 */
const VERSION_WORDS = [
  '版',
  '国语',
  '粤语',
  '普通话',
  '中字',
  '中文字幕',
  '双语',
  '国英双语',
  '原声',
  '高清',
  '超清',
  '蓝光',
  '完整版',
  '未删减',
  '加长版',
  '正片',
];

function stripVersionWords(text: string): string {
  let out = text;
  for (const word of VERSION_WORDS) {
    out = out.split(word).join('');
  }
  return out;
}

/**
 * 匹配打分：年份完全一致 100 分，差一年 60 分。
 *
 * 标题判定比"前缀相似"严：多出来的部分剥掉版本标记（国语/蓝光/版…）后必须为空，
 * 或是一个 4 位年份。这条规则是被真实数据逼出来的——放宽到"差 4 个字也算"时
 * 「星际穿越中的科学」（纪录片）会被当成「星际穿越」采进来；
 * 而续集数字（移动迷宫 / 移动迷宫2）更是一个都不能容忍，串一部就全站错片。
 */
export function scoreMatch(
  target: { title: string; year?: string; alt?: string[] },
  item: { name: string; year: string }
): number | null {
  const name = normalizeTitle(item.name);
  if (!name) return null;
  if (DENY_WORDS.some((word) => name.includes(normalizeTitle(word)))) {
    return null;
  }

  const itemYear = item.year.slice(0, 4);
  const targetYear = (target.year ?? '').slice(0, 4);
  if (/^\d{4}$/.test(itemYear) && /^\d{4}$/.test(targetYear)) {
    if (Math.abs(Number(itemYear) - Number(targetYear)) > YEAR_TOLERANCE) {
      return null;
    }
  }

  const bases = [target.title, ...(target.alt ?? [])]
    .map(normalizeTitle)
    .filter(Boolean);

  const distances: number[] = [];
  for (const base of bases) {
    if (base === name) {
      distances.push(0);
      continue;
    }
    // 只允许「一端是另一端的前缀」，多余部分剥掉版本标记后必须为空或 4 位年份。
    // 不做「差不多个字就算」的模糊匹配：数字后缀是多出来的续集，
    // 一旦容忍（移动迷宫 / 移动迷宫2 差 1 个字）就会把续集的线路塞进第一部。
    const extra = name.startsWith(base)
      ? name.slice(base.length)
      : base.startsWith(name)
        ? base.slice(name.length)
        : null;
    if (extra === null) continue;

    const rest = stripVersionWords(extra);
    if (rest === '' || /^\d{4}$/.test(rest)) {
      distances.push(0);
    }
  }

  if (distances.length === 0) return null;

  const score = itemYear === targetYear ? 100 : 60;
  return score - Math.min(...distances) * 5;
}

function stripHtml(raw: string): string {
  return (raw ?? '').replace(HTML_TAG_RE, ' ').replace(/\s+/g, ' ').trim();
}

function uniquePush(list: string[], value: string) {
  if (value && !list.includes(value)) list.push(value);
}

/** 搜索单个采集源；失败直接抛出，由上层记进 failedSources */
async function searchSource(
  source: string,
  endpoint: string,
  keyword: string
): Promise<CmsItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);

  try {
    const url = `${endpoint}?ac=detail&wd=${encodeURIComponent(keyword)}`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'application/json,text/plain,*/*',
      },
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const data = (await response.json()) as { list?: CmsRawItem[] };
    return (data.list ?? [])
      .map((item) => ({
        source,
        name: (item.vod_name ?? '').trim(),
        year: String(item.vod_year ?? '').trim(),
        poster: (item.vod_pic ?? '').trim(),
        summary: stripHtml(item.vod_content ?? ''),
        category: (item.vod_class ?? item.type_name ?? '').trim(),
        lines: parsePlayUrls(item.vod_play_url ?? ''),
      }))
      .filter((item) => item.name && item.lines.length > 0);
  } finally {
    clearTimeout(timer);
  }
}

/** 把所有采集源打一遍，返回命中条目与失败源 */
export async function searchCms(keyword: string): Promise<{
  items: CmsItem[];
  okSources: number;
  failedSources: string[];
}> {
  const settled = await mapLimit(
    CMS_SOURCES,
    SEARCH_CONCURRENCY,
    async (source) => {
      try {
        const items = await searchSource(source.name, source.endpoint, keyword);
        return { ok: true as const, items };
      } catch {
        return { ok: false as const, name: source.name };
      }
    }
  );

  const items: CmsItem[] = [];
  const failedSources: string[] = [];
  let okSources = 0;

  for (const result of settled) {
    if (result.ok) {
      okSources += 1;
      items.push(...result.items);
    } else {
      failedSources.push(result.name);
    }
  }

  return { items, okSources, failedSources };
}

/** 生成 slug 形式的 movie id：中文标题落不出字母时用 movie-年份-hash */
export function slugifyMovieId(title: string, year?: string): string {
  const yearPart = (year ?? '').replace(/\D/g, '').slice(0, 4);
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  if (ascii.length >= 3) {
    return yearPart ? `${ascii}-${yearPart}` : ascii;
  }

  const hash = createHash('sha1')
    .update(`${title}|${year ?? ''}`)
    .digest('hex')
    .slice(0, 6);
  return yearPart ? `movie-${yearPart}-${hash}` : `movie-${hash}`;
}

/** 把命中同一片名的条目合并成一个 draft（跨源，线路按 url 去重） */
function buildDraft(
  input: CollectInput,
  group: { items: CmsItem[]; score: number }
): MovieDraft {
  const { items } = group;
  const primary = items[0];

  const lines: MovieDraftSource[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    for (const line of item.lines) {
      if (seen.has(line.url)) continue;
      seen.add(line.url);
      lines.push({
        name: line.name,
        url: line.url,
        source: item.source,
        status: 'unknown',
        ms: 0,
      });
    }
  }

  // https 排前面：混入 http 线路会让前台触发混合内容拦截
  lines.sort(
    (a, b) =>
      Number(b.url.startsWith('https')) - Number(a.url.startsWith('https'))
  );

  const poster =
    items.map((item) => item.poster).find((pic) => pic.startsWith('https')) ??
    items.map((item) => item.poster).find(Boolean) ??
    '';
  const summary =
    items.map((item) => item.summary).find((text) => text.length > 40) ??
    primary.summary;
  const year = (input.year ?? '').trim() || primary.year.slice(0, 4);

  // 源站分类写法不统一（动作片 / 动作 / 动作,冒险），把所有源的分类合起来再归一化，
  // 免得同一个类型在库里长出「动作」和「动作片」两个筛选项。
  const tags = canonicalizeTags(
    items.flatMap((item) => splitTagText(item.category)),
    input.tagVocabulary
  ).tags;

  return {
    id: slugifyMovieId(input.title, year),
    title: input.title,
    year,
    poster,
    summary: summary.slice(0, 400),
    tags,
    sources: lines.map((line, index) => ({
      ...line,
      name: `线路 ${index + 1} · ${line.source}`,
    })),
    origin: {
      vodName: primary.name,
      vodYear: primary.year,
      score: group.score,
      sources: Array.from(new Set(items.map((item) => item.source))),
    },
  };
}

/**
 * 同一个 id 的候选合并成一条。
 * 源站会把同一部片拆成「X」「X(普通话版)」两条，落在同一个 id 上时若都展示，
 * 后台就会出现两张看起来一样、导入后互相覆盖的卡。
 */
function mergeDraftsById(drafts: MovieDraft[]): MovieDraft[] {
  const byId = new Map<string, MovieDraft>();

  for (const draft of drafts) {
    const existing = byId.get(draft.id);
    if (!existing) {
      byId.set(draft.id, draft);
      continue;
    }

    const seen = new Set(existing.sources.map((line) => line.url));
    for (const line of draft.sources) {
      if (seen.has(line.url)) continue;
      seen.add(line.url);
      existing.sources.push(line);
    }

    existing.origin.sources = Array.from(
      new Set([...existing.origin.sources, ...draft.origin.sources])
    );
    if (draft.origin.score > existing.origin.score) {
      existing.origin = { ...draft.origin, sources: existing.origin.sources };
    }
    if (!existing.poster) existing.poster = draft.poster;
    if (!existing.summary) existing.summary = draft.summary;
    if (existing.tags.length === 0) existing.tags = draft.tags;
  }

  return Array.from(byId.values())
    .map((draft) => ({
      ...draft,
      sources: draft.sources.map((line, index) => ({
        ...line,
        name: `线路 ${index + 1} · ${line.source}`,
      })),
    }))
    .sort((a, b) => {
      if (b.origin.score !== a.origin.score) {
        return b.origin.score - a.origin.score;
      }
      return b.sources.length - a.sources.length;
    });
}

/**
 * 采集入口：搜索 → 匹配 → 合并，返回**全部**候选（不截断、不探活）。
 *
 * 命令行批量采集（`pnpm movies crawl`）用这个：seed 场景要的是「这部片一共能搜到多少条」，
 * 不是后台卡片要展示的那几个。探活留给 Pass B，两边都不重复打网络。
 */
export async function collectMovieCandidates(
  input: CollectInput
): Promise<CollectResult> {
  const keywords: string[] = [];
  uniquePush(keywords, input.title.trim());
  for (const alt of input.alt ?? []) uniquePush(keywords, alt.trim());

  const hits: CmsItem[] = [];
  const failedSources: string[] = [];

  for (const keyword of keywords) {
    if (!keyword) continue;
    const result = await searchCms(keyword);
    hits.push(...result.items);
    result.failedSources.forEach((name) => uniquePush(failedSources, name));
  }

  // 打分并按「归一化片名」聚合：同一部片在不同源里可能叫「X」「X 蓝光」等
  const groups = new Map<string, { items: CmsItem[]; score: number }>();
  for (const item of hits) {
    const score = scoreMatch(input, item);
    if (score === null) continue;

    const key = normalizeTitle(item.name);
    const group = groups.get(key);
    if (group) {
      group.items.push(item);
      group.score = Math.max(group.score, score);
    } else {
      groups.set(key, { items: [item], score });
    }
  }

  return {
    drafts: mergeDraftsById(
      Array.from(groups.values()).map((group) => buildDraft(input, group))
    ),
    okSources: CMS_SOURCES.length - failedSources.length,
    failedSources,
    tagVocabulary: input.tagVocabulary ?? [],
  };
}

/**
 * 后台采集入口：只留前几个候选，并对每个候选的前几条线路做粗筛探活。
 * 后台是「人挑一条导入」，候选太多反而要翻半天；粗筛只探样例，够判断值不值得导。
 */
export async function collectMovieDrafts(
  input: CollectInput
): Promise<CollectResult> {
  const candidates = await collectMovieCandidates(input);
  const drafts = candidates.drafts.slice(0, MAX_DRAFTS);

  // 所有候选的样例线路摊平后一次探活：逐个 draft 串行会把「并发 6」变成四波，
  // 每波都可能等满超时（4 × 6s）。去重后一次打完，再用 url 回填各自的 draft。
  const samples = Array.from(
    new Set(
      drafts.flatMap((draft) =>
        draft.sources.slice(0, MAX_PROBE_PER_DRAFT).map((line) => line.url)
      )
    )
  );
  if (samples.length === 0) return { ...candidates, drafts };

  const probed = await probeHlsUrls(samples);
  for (const draft of drafts) {
    draft.sources = draft.sources.map((line) => {
      const hit = probed[line.url];
      return hit ? { ...line, ...hit } : line;
    });
  }

  return { ...candidates, drafts };
}

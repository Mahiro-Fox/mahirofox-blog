/**
 * 全部 agent 工具，集中在这一个文件里。
 *
 * 之前工具散在四个地方：`ai-tools/tools_runner.py`（Python 子进程）、`tools/web-fetch.ts`、
 * `tools/calculator.ts`、`tools/movie.ts`。Python 那套是为了跑 `web_fetch` 而多起一个进程、
 * 镜像里还得装 python3，收益不抵成本，已改成纯 TS 的 fetch + HTML 去标签；
 * 计算器那种「模型自己能算」的工具直接删了。
 *
 * 形状问题：Mastra agent 吃 `createTool`，`/next-api/chat` 的 `ToolLoopAgent` 吃 AI SDK 的
 * `tool()`，两边类型互相不兼容（ai@7 允许 description 是函数、Mastra 只收 string，
 * providerOptions 的索引签名也对不上）。所以这里是「一份实现 + 两个薄壳」：
 * 抓取逻辑和 zod schema 只写一次，Mastra 壳直接导出，chat 用到的那个在 `chatTools` 里再包一层。
 * 新增工具就加在这个文件里，不要再开新文件。
 *
 * 约定：
 * - 工具只做「形状裁剪」：抓取 / 匹配 / 校验的判定逻辑放 `src/lib/`，工具里不重写一遍。
 * - 返回给模型的内容要克制：网页只截前 4000 字符，线路只给样例，避免烧上下文。
 */

import { createTool } from '@mastra/core/tools';
import { tool } from 'ai';
import { z } from 'zod';
import { goFetch } from '@/lib/integrations/go-api';
import { CMS_SOURCES } from '@/lib/movies/cms-sources';
import { searchCms } from '@/lib/movies/collect';
import { probeHlsUrl } from '@/lib/movies/probe';
import { mapLimit } from '@/lib/shared/async';

// ---------------------------------------------------------------------------
// web_fetch：抓网页 → 可读纯文本
// ---------------------------------------------------------------------------

const WEB_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
/** 抓取上限：再大也塞不进上下文，还容易被对端灌爆内存 */
const WEB_MAX_BYTES = 1_000_000;
/** 返回给模型的最大字符数 */
const WEB_MAX_CHARS = 4000;
const WEB_TIMEOUT_MS = 10_000;

/** 这些标签里的内容对模型没意义，整块丢掉 */
const SKIP_ELEMENTS = 'script|style|noscript|svg|head|iframe|template';

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  middot: '·',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  laquo: '«',
  raquo: '»',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1].toLowerCase() === 'x'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

/** 压缩行内空白、丢掉空行：HTML 里的缩进对模型是纯噪音 */
function collapseLines(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** HTML → 可读文本。导出是为了单测；工具内部只通过 runWebFetch 用它。 */
export function htmlToText(html: string): string {
  const withoutBlocks = html
    .replace(
      new RegExp(`<(${SKIP_ELEMENTS})\\b[^>]*>[\\s\\S]*?</\\1>`, 'gi'),
      ' '
    )
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const withBreaks = withoutBlocks
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|td|th|section|article)>/gi, '\n');

  // 行内标签直接删掉而不是换成空格：中文正文常被拆成 <span>星</span><span>际</span>，
  // 换成空格会把词拆开（"星 际"）；英文的断词空格一般本来就在文本节点里。
  return collapseLines(decodeEntities(withBreaks.replace(/<[^>]+>/g, '')));
}

/** 只读前 N 字节：大页面读到上限就断开，别把整个 body 拉下来 */
async function readCapped(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';

  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});

  const merged = new Uint8Array(Math.min(size, limit));
  let offset = 0;
  for (const chunk of chunks) {
    const rest = Math.min(chunk.byteLength, merged.byteLength - offset);
    if (rest <= 0) break;
    merged.set(chunk.subarray(0, rest), offset);
    offset += rest;
  }
  return new TextDecoder('utf-8').decode(merged);
}

async function runWebFetch(rawUrl: string) {
  const url = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`URL 不合法：${url}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`仅支持 http/https URL，收到：${parsed.protocol}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEB_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': WEB_USER_AGENT, Accept: '*/*' },
      signal: controller.signal,
      redirect: 'follow',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const contentType = response.headers.get('content-type') ?? '';
    const raw = await readCapped(response, WEB_MAX_BYTES);
    // JSON / 纯文本原样给模型；HTML 才去标签，否则会把 JSON 结构也吃掉
    const body = /json|text\/plain/i.test(contentType)
      ? raw.trim()
      : htmlToText(raw);

    return {
      url,
      content_type: contentType,
      text: body.slice(0, WEB_MAX_CHARS),
    };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`抓取超时（${WEB_TIMEOUT_MS / 1000}s）：${url}`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const WEB_FETCH_DESCRIPTION =
  '抓取指定网页并提取可读纯文本（含 JSON API），用于查询游戏攻略 Wiki、百科、VRChat 世界等任意外部网页，返回前 4000 字符。';

const webFetchInput = z.object({
  url: z.string().url().describe('要抓取的 http/https 网页地址'),
});

export const webFetch = createTool({
  id: 'web_fetch',
  description: WEB_FETCH_DESCRIPTION,
  inputSchema: webFetchInput,
  execute: async ({ url }) => runWebFetch(url),
});

/** `/next-api/chat` 用的工具集：只有 web_fetch，算术让模型自己算 */
export const chatTools = {
  web_fetch: tool({
    description: WEB_FETCH_DESCRIPTION,
    inputSchema: webFetchInput,
    execute: async ({ url }) => runWebFetch(url),
  }),
};

// ---------------------------------------------------------------------------
// 影视采集：给 movie-collector agent 用
// ---------------------------------------------------------------------------

/** 单次返回给模型的条目上限：再多也没意义，只会挤占上下文 */
const MAX_ITEMS = 16;
const MAX_LINES_PER_ITEM = 3;
const PROBE_CONCURRENCY = 4;

export const movieSearchSources = createTool({
  id: 'movie_search_sources',
  description: `按关键词在 ${CMS_SOURCES.length} 个公开影视采集源（量子/非凡/魔都/如意/极速/金鹰…）里搜索，返回候选条目：片名、年份、分类、海报、以及该条目的 m3u8 线路（每条最多给 3 个）。只返回 m3u8，mp4 与其他格式已被丢弃。找不到就说明关键词不对，换台译名 / 英文名 / 去掉副标题再试。`,
  inputSchema: z.object({
    keyword: z
      .string()
      .min(1)
      .describe('搜索关键词，通常是片名；可带年份或副标题'),
  }),
  execute: async ({ keyword }) => {
    const { items } = await searchCms(keyword);

    // 同一源站同名条目往往重复出现（不同清晰度），按「源站+片名」去重
    const seen = new Set<string>();
    const picked = items
      .filter((item) => {
        const key = `${item.source}|${item.name}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, MAX_ITEMS)
      .map((item) => ({
        name: item.name,
        year: item.year,
        source: item.source,
        category: item.category,
        lineCount: item.lines.length,
        lines: item.lines.slice(0, MAX_LINES_PER_ITEM).map((line) => line.url),
      }));

    return { total: items.length, items: picked };
  },
});

export const movieListTags = createTool({
  id: 'movie_list_tags',
  description:
    '查询影视库现有的标签全集（前台筛选下拉用的就是这份词表）。要提标签、或者拿不准某个类型词该怎么写时先调它：能沿用库里的写法就沿用，只有确实没有对应类型才提新标签。',
  inputSchema: z.object({}),
  execute: async () => {
    try {
      // 列表接口的 tags 是全库 DISTINCT，pageSize=1 只是把响应体积压到最小
      const data = await goFetch<MoviePage>('/api/movies?pageSize=1');
      const tags = data.tags ?? [];
      return { total: tags.length, tags };
    } catch {
      // 词表查不到不该让对话崩掉，让模型明确知道「没拿到」即可
      return { total: 0, tags: [] };
    }
  },
});

export const movieProbeSources = createTool({
  id: 'movie_probe_sources',
  description:
    '校验 m3u8 线路是否可播：GET 读首块并确认以 #EXTM3U 开头。状态含义：ok 可播 / blocked 被拒(401/403/429/451，内容还在) / dead 失效(404/410 或返回的不是播放列表) / unknown 超时或 5xx（源站抖动，不能算死）。注意这是服务器侧探测，有地域偏差，只能作参考，不能当最终结论。',
  inputSchema: z.object({
    urls: z
      .array(z.string())
      .min(1)
      .max(8)
      .describe('要校验的 m3u8 地址，一次最多 8 条'),
  }),
  execute: async ({ urls }) => {
    const results = await mapLimit(urls, PROBE_CONCURRENCY, async (url) => {
      const probed = await probeHlsUrl(url);
      return { url, status: probed.status, code: probed.code };
    });
    return { results };
  },
});

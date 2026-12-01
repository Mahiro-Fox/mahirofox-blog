/**
 * 影视采集命令行（替代早先 `.workbuddy/movies-crawl/` 下那套 Python 脚本，全部合并到这一个文件）。
 *
 * 用法：
 *   pnpm movies sources                                 # 采集源健康检查
 *   pnpm movies crawl --title 星际穿越 --year 2014        # 单部：搜候选
 *   pnpm movies crawl --file movies.json                 # 批量：片单文件
 *   pnpm movies verify --in candidates.json              # 探活 + 每部挑线
 *   pnpm movies audit  --in final.json                   # 体检：跨片重复 / 线路数 / 缺元数据
 *   pnpm movies sql    --in final.json --out movies.sql   # 生成幂等 INSERT 脚本
 *
 * 常用参数：
 *   crawl  --title <片名> --year <年份> --alt <别名,逗号分隔> --file <片单.json>
 *          --out <candidates.json> --concurrency 4
 *   verify --in <candidates.json> --out <final.json> --min 3 --max 8 --concurrency 24
 *   sql    --in <final.json> --merge <库内快照.json> --out <movies.sql> --table movies
 *
 * 约定：
 * - 只读写 JSON 文件，**不连数据库**；SQL 生成后由人确认再执行（谨记线上库不做删除）。
 * - 匹配 / 探活的判定规则全部复用 `src/lib/movies`，脚本里不另写一套，否则两边会不一致。
 * - 流程是三段式的：crawl 产出「候选」快照，verify 产出「定稿」快照，sql 只负责渲染。
 *   中间结果留在磁盘上，任何一步都可以单独重跑（探活失败重跑 verify 即可，不用重新抓）。
 */

import { readFile, writeFile } from 'node:fs/promises';
import { CMS_SOURCES } from '@/lib/movies/cms-sources';
import { collectMovieCandidates, searchCms } from '@/lib/movies/collect';
import { probeHlsUrl } from '@/lib/movies/probe';
import { mapLimit } from '@/lib/shared/async';

// === 参数解析 ===

type Flags = Map<string, string | true>;

const USAGE = `影视采集命令行

  pnpm movies sources [--keyword 星际穿越]
  pnpm movies crawl   (--title 片名 [--id id] [--year 年份] [--alt 别名,别名]
                      | --file 片单.json)
                      [--out candidates.json] [--concurrency 4]
  pnpm movies verify  [--in candidates.json] [--out final.json]
                      [--min 3] [--max 8] [--concurrency 24]
  pnpm movies audit   [--in final.json] [--min 3]
  pnpm movies sql     [--in final.json] [--merge 库快照.json] [--out movies.sql]

片单文件是 JSON 数组，元素 { id?, title, year?, alt? }；库快照同理，但带完整字段：
  psql -Atc "select json_agg(t) from movies t" > movies.json
带 id 才能 upsert 回原来那一行（中文标题 slug 出来是 hash，不带 id 会当新片插入）。
`;

function parseFlags(argv: string[]): Flags {
  const flags: Flags = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) continue;
    const name = arg.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      flags.set(name, true);
    } else {
      flags.set(name, next);
      index += 1;
    }
  }
  return flags;
}

function textFlag(flags: Flags, name: string, fallback?: string): string {
  const value = flags.get(name);
  return typeof value === 'string' ? value : (fallback ?? '');
}

function numberFlag(flags: Flags, name: string, fallback: number): number {
  const value = Number(textFlag(flags, name));
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function hasFlag(flags: Flags, name: string): boolean {
  return flags.has(name);
}

// === 通用工具 ===

interface CrawlTarget {
  /** 指定 id 时以此为准（从库里导出的片单带着 id，重跑才是 upsert 而不是新建一行） */
  id?: string;
  title: string;
  year?: string;
  /** 备用片名：台译 / 港译 / 英文原名 */
  alt?: string[];
}

/** 线路归属键：同一个 CDN 路径换个域名还是同一条线，所以只看 path */
function pathKey(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase().replace(/\/+$/, '');
  } catch {
    return url.toLowerCase();
  }
}

function dedupe<T>(items: T[]): T[] {
  return Array.from(new Set(items));
}

function percent(done: number, total: number): string {
  return total === 0 ? '100%' : `${Math.floor((done / total) * 100)}%`;
}

/** 按显示宽度左对齐（中文占两格），不然日志里的列会参差 */
function padDisplay(text: string, width: number): string {
  const used = Array.from(text).reduce(
    (sum, char) => sum + (char.charCodeAt(0) > 0x2e80 ? 2 : 1),
    0
  );
  return text + ' '.repeat(Math.max(0, width - used));
}

async function readJson<T>(file: string): Promise<T> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (error) {
    throw new Error(
      `读取 ${file} 失败：${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function writeJson(file: string, data: unknown): Promise<void> {
  await writeFile(file, `${JSON.stringify(data, null, 1)}\n`, 'utf8');
}

/** 片单：`--file` 优先，否则用 `--title/--year/--alt` 拼一条 */
async function resolveTargets(flags: Flags): Promise<CrawlTarget[]> {
  const file = textFlag(flags, 'file');
  if (file) {
    const parsed = await readJson<unknown>(file);
    // 兼容 { movies: [...] } 与裸数组两种写法
    const list = Array.isArray(parsed)
      ? parsed
      : ((parsed as { movies?: unknown }).movies ?? []);
    if (!Array.isArray(list)) throw new Error('片单文件必须是 JSON 数组');

    return list
      .map((item) => {
        const record = item as CrawlTarget & { alt?: string | string[] };
        return {
          id: record.id ? String(record.id).trim() : undefined,
          title: String(record.title ?? '').trim(),
          year: record.year ? String(record.year).trim() : undefined,
          alt: Array.isArray(record.alt)
            ? record.alt.map(String)
            : record.alt
              ? String(record.alt)
                  .split(/[,，]/)
                  .map((name) => name.trim())
                  .filter(Boolean)
              : undefined,
        };
      })
      .filter((target) => target.title);
  }

  const title = textFlag(flags, 'title').trim();
  if (!title) throw new Error('缺少片名：用 --title，或用 --file 指定片单');
  const alt = textFlag(flags, 'alt')
    .split(/[,，]/)
    .map((name) => name.trim())
    .filter(Boolean);

  return [
    {
      id: textFlag(flags, 'id').trim() || undefined,
      title,
      year: textFlag(flags, 'year').trim() || undefined,
      alt,
    },
  ];
}

// === sources：采集源健康检查 ===

async function runSources(flags: Flags): Promise<number> {
  const keyword = textFlag(flags, 'keyword', '星际穿越');
  const startedAt = Date.now();
  const result = await searchCms(keyword);
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);

  const hits = new Map<string, number>();
  for (const item of result.items) {
    hits.set(item.source, (hits.get(item.source) ?? 0) + 1);
  }

  const failed = new Set(result.failedSources);
  const rows = CMS_SOURCES.map((source) => ({
    name: source.name,
    ok: !failed.has(source.name),
    hits: hits.get(source.name) ?? 0,
  })).sort((a, b) => Number(b.ok) - Number(a.ok) || b.hits - a.hits);

  console.log(`关键词「${keyword}」 用时 ${elapsed}s\n`);
  for (const row of rows) {
    const status = row.ok ? '  OK  ' : ' FAIL ';
    console.log(`${status} ${padDisplay(row.name, 10)} 命中 ${row.hits}`);
  }

  console.log(
    `\n可用 ${rows.filter((row) => row.ok).length}/${CMS_SOURCES.length}` +
      (failed.size > 0 ? `；失败：${Array.from(failed).join('、')}` : '')
  );
  // 源站域名换得勤，有失败是常态，不当成命令失败处理
  return 0;
}

// === crawl：搜索 + 匹配，产出候选快照 ===

async function runCrawl(flags: Flags): Promise<number> {
  const targets = await resolveTargets(flags);
  const out = textFlag(flags, 'out', 'candidates.json');
  const concurrency = numberFlag(flags, 'concurrency', 4);
  const collected: MovieDraft[] = [];
  let done = 0;

  const results = await mapLimit(targets, concurrency, async (target) => {
    try {
      const result = await collectMovieCandidates({
        title: target.title,
        year: target.year,
        alt: target.alt,
      });

      // 片单里指定了 id 就用它：中文标题 slug 出来是一串 hash，
      // 不指定的话重跑会生成新 id、把同一部片又插一条。
      const drafts = target.id
        ? result.drafts.map((draft) => ({ ...draft, id: target.id as string }))
        : result.drafts;

      // 同一个 id 只留最强的候选：源站会把同一部片拆成「X」「X 普通话版」，
      // 全留着会让 verify 之后同一 id 出现两条互相覆盖的 INSERT。
      const byId = new Map<string, MovieDraft>();
      for (const draft of drafts) {
        const previous = byId.get(draft.id);
        if (
          !previous ||
          draft.sources.length > previous.sources.length ||
          (draft.sources.length === previous.sources.length &&
            draft.origin.score > previous.origin.score)
        ) {
          byId.set(draft.id, draft);
        }
      }

      return {
        target,
        drafts: Array.from(byId.values()),
        failedSources: result.failedSources,
      };
    } catch {
      return {
        target,
        drafts: [] as MovieDraft[],
        // 整部片搜索异常时按「所有源都失败」计，别让日志显示成 16/17 的假健康
        failedSources: CMS_SOURCES.map((source) => source.name),
      };
    } finally {
      done += 1;
      process.stdout.write(
        `\r采集 ${done}/${targets.length}（${percent(done, targets.length)}）`
      );
    }
  });

  console.log('');
  for (const item of results) {
    const lines = item.drafts.reduce(
      (sum, draft) => sum + draft.sources.length,
      0
    );
    const flag = item.drafts.length === 0 ? '  <== 无匹配' : '';
    console.log(
      `${item.target.title}（${item.target.year ?? '不限年份'}）` +
        ` 候选 ${item.drafts.length} 条 / 线路 ${lines} 条` +
        ` · 采集源 ${CMS_SOURCES.length - item.failedSources.length}/${CMS_SOURCES.length}${flag}`
    );
    item.drafts.forEach((draft) => collected.push(draft));
  }

  await writeJson(out, collected);
  console.log(
    `\n已写入 ${out}：${collected.length} 部 / ${collected.reduce(
      (sum, draft) => sum + draft.sources.length,
      0
    )} 条线路（未探活，下一步 pnpm movies verify）`
  );

  const missing = results.filter((item) => item.drafts.length === 0);
  if (missing.length > 0) {
    console.log(
      `无匹配 ${missing.length} 部：${missing
        .map((item) => item.target.title)
        .join('、')}`
    );
  }
  return 0;
}

// === verify：探活 + 每部挑线，产出定稿快照 ===

async function runVerify(flags: Flags): Promise<number> {
  const input = textFlag(flags, 'in', 'candidates.json');
  const out = textFlag(flags, 'out', 'final.json');
  const min = numberFlag(flags, 'min', 3);
  const max = numberFlag(flags, 'max', 8);
  const concurrency = numberFlag(flags, 'concurrency', 24);

  const drafts = await readJson<MovieDraft[]>(input);
  const urls = dedupe(
    drafts.flatMap((draft) => draft.sources.map((source) => source.url))
  );
  console.log(`待探活 ${urls.length} 条线路（并发 ${concurrency}）`);

  let done = 0;
  const startedAt = Date.now();
  const statuses = new Map<string, MovieSourceStatus>();
  await mapLimit(urls, concurrency, async (url) => {
    const result = await probeHlsUrl(url);
    statuses.set(url, result.status);
    done += 1;
    if (done % 20 === 0 || done === urls.length) {
      process.stdout.write(
        `\r探活 ${done}/${urls.length}（${percent(done, urls.length)}）`
      );
    }
  });
  console.log(
    `\n探活完成，用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`
  );

  const tally: Record<MovieSourceStatus, number> = {
    ok: 0,
    blocked: 0,
    dead: 0,
    unknown: 0,
  };
  for (const status of statuses.values()) tally[status] += 1;
  console.log(
    `可用 ${tally.ok} · 受限 ${tally.blocked} · 失效 ${tally.dead} · 未知 ${tally.unknown}\n`
  );

  const short: string[] = [];
  for (const draft of drafts) {
    const picked: MovieDraftSource[] = [];
    const seenPath = new Set<string>();
    // 同一采集源最多 2 条：单个源集中挂了，整部片就没得看了
    const perSource = new Map<string, number>();

    for (const source of draft.sources) {
      if (statuses.get(source.url) !== 'ok') continue;
      const key = pathKey(source.url);
      if (seenPath.has(key)) continue;
      const used = perSource.get(source.source) ?? 0;
      if (used >= 2) continue;

      seenPath.add(key);
      perSource.set(source.source, used + 1);
      picked.push({ ...source, status: 'ok' });
      if (picked.length >= max) break;
    }

    draft.sources = picked.map((source, index) => ({
      ...source,
      name: `线路 ${index + 1} · ${source.source}`,
    }));
    console.log(`${draft.title}（${draft.year}） ${draft.sources.length} 条`);
    if (draft.sources.length < min)
      short.push(`${draft.title}(${draft.sources.length})`);
  }

  await writeJson(out, drafts);
  console.log(
    `\n已写入 ${out}：${drafts.length} 部 / ${drafts.reduce(
      (sum, draft) => sum + draft.sources.length,
      0
    )} 条线路`
  );
  if (short.length > 0)
    console.log(`可用线路不足 ${min} 条：${short.join('、')}`);
  return 0;
}

// === audit：数据体检 ===

async function runAudit(flags: Flags): Promise<number> {
  const input = textFlag(flags, 'in', 'final.json');
  const min = numberFlag(flags, 'min', 3);
  const drafts = await readJson<MovieDraft[]>(input);
  const problems: string[] = [];

  // 1. 跨片重复路径：一条线路同时挂到两部片，等于其中一部必定播错
  const byPath = new Map<string, MovieDraft[]>();
  for (const draft of drafts) {
    for (const source of draft.sources) {
      const key = pathKey(source.url);
      const owners = byPath.get(key) ?? [];
      if (!owners.includes(draft)) owners.push(draft);
      byPath.set(key, owners);
    }
  }
  for (const [key, owners] of byPath) {
    if (owners.length < 2) continue;
    problems.push(
      `跨片重复线路：${owners.map((draft) => draft.title).join(' / ')} <- ${key}`
    );
  }

  // 2. 行内重复 / 线路过少 / 元数据缺失
  for (const draft of drafts) {
    const keys = draft.sources.map((source) => pathKey(source.url));
    const inside = keys.filter((key, index) => keys.indexOf(key) !== index);
    if (inside.length > 0) {
      problems.push(`行内重复线路：${draft.title} ×${inside.length}`);
    }
    if (draft.sources.length < min) {
      problems.push(
        `线路不足 ${min} 条：${draft.title}（${draft.sources.length}）`
      );
    }
    if (!draft.poster) problems.push(`缺海报：${draft.title}`);
    if (!draft.summary) problems.push(`缺简介：${draft.title}`);
    if (draft.tags.length === 0) problems.push(`缺标签：${draft.title}`);
    if (!/^\d{4}$/.test(draft.year)) {
      problems.push(`年份不规范：${draft.title} -> "${draft.year}"`);
    }
  }

  const count = draftCount(drafts);
  console.log(
    `${drafts.length} 部 / ${count} 条线路 · 标签 ${
      dedupe(drafts.flatMap((draft) => draft.tags)).length
    } 个`
  );
  if (problems.length === 0) {
    console.log('未发现问题');
    return 0;
  }
  console.log(`\n发现 ${problems.length} 个问题：`);
  problems.forEach((problem) => console.log(`  - ${problem}`));
  return 1;
}

function draftCount(drafts: MovieDraft[]): number {
  return drafts.reduce((sum, draft) => sum + draft.sources.length, 0);
}

// === sql：渲染幂等 INSERT ===

function sqlLiteral(value: string): string {
  // standard_conforming_strings=on 时反斜杠是普通字符，只有单引号需要转义
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlTags(tags: string[]): string {
  if (tags.length === 0) return `'{}'::text[]`;
  return `ARRAY[${tags.map(sqlLiteral).join(', ')}]::text[]`;
}

/** 库内快照的一行：字段允许缺失（手写的小样本也能合并） */
interface ExistingRow {
  id: string;
  title?: string;
  poster?: string;
  year?: string | number;
  tags?: string[];
  summary?: string;
  sources?: { name?: string; url: string }[];
}

/** 库内已有数据（JSON 快照）与采集结果按 id 对齐，线路按路径去重、库内在前 */
function mergeWithExisting(
  incoming: MovieDraft[],
  existing: ExistingRow[]
): MovieDraft[] {
  const merged: MovieDraft[] = [];
  const used = new Set<string>();

  for (const movie of existing) {
    const draft = incoming.find((item) => item.id === movie.id);
    const seen = new Set<string>();
    const lines: MovieDraftSource[] = [];

    for (const line of [
      ...(movie.sources ?? []).map((source) => ({
        name: source.name ?? '',
        url: source.url,
        source: source.name?.split('·').pop()?.trim() || '库内',
        status: 'unknown' as MovieSourceStatus,
        ms: 0,
      })),
      ...(draft?.sources ?? []),
    ]) {
      const key = pathKey(line.url);
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(line);
    }

    if (draft) used.add(draft.id);
    merged.push({
      id: movie.id,
      title: movie.title || draft?.title || movie.id,
      year: String(movie.year ?? draft?.year ?? ''),
      poster: movie.poster || draft?.poster || '',
      summary: movie.summary || draft?.summary || '',
      tags: (movie.tags ?? []).length > 0 ? movie.tags! : (draft?.tags ?? []),
      sources: lines.map((line, index) => ({
        ...line,
        name: `线路 ${index + 1} · ${line.source}`,
      })),
      origin: draft?.origin ?? {
        vodName: movie.title || movie.id,
        vodYear: String(movie.year ?? ''),
        score: 100,
        sources: ['库内快照'],
      },
    });
  }

  // 采集到但库里没有的影片，按新建处理
  for (const draft of incoming) {
    if (used.has(draft.id)) continue;
    merged.push(draft);
  }
  return merged;
}

function buildSql(movies: MovieDraft[], table: string): string {
  const lines: string[] = [
    '-- ============================================================',
    '-- mahirofox-blog 影视种子数据（pnpm movies sql 生成）',
    `-- 影片 ${movies.length} 部    线路 ${draftCount(movies)} 条`,
    '-- 线路均经过 HTTP 探活：200/206 且首块以 #EXTM3U 开头才保留',
    '-- 幂等：ON CONFLICT (id) DO UPDATE，可重复执行；脚本只做插入与更新',
    '-- ============================================================',
    '',
  ];

  movies.forEach((movie, index) => {
    const sources = JSON.stringify(
      movie.sources.map((source) => ({ name: source.name, url: source.url }))
    );
    lines.push(
      '-- ' + '-'.repeat(72),
      `-- [${index + 1}/${movies.length}] ${movie.title}（${movie.year}） ${movie.sources.length} 条线路`,
      '-- ' + '-'.repeat(72),
      `INSERT INTO ${table} (id, title, poster, year, tags, summary, sources)`,
      'VALUES (',
      `  ${sqlLiteral(movie.id)},`,
      `  ${sqlLiteral(movie.title)},`,
      `  ${sqlLiteral(movie.poster)},`,
      `  ${sqlLiteral(movie.year)},`,
      `  ${sqlTags(movie.tags)},`,
      `  ${sqlLiteral(movie.summary)},`,
      `  ${sqlLiteral(sources)}::jsonb`,
      ')',
      'ON CONFLICT (id) DO UPDATE SET',
      '  title = EXCLUDED.title,',
      '  poster = EXCLUDED.poster,',
      '  year = EXCLUDED.year,',
      '  tags = EXCLUDED.tags,',
      '  summary = EXCLUDED.summary,',
      '  sources = EXCLUDED.sources,',
      '  updated_at = now();',
      ''
    );
  });

  return lines.join('\n');
}

async function runSql(flags: Flags): Promise<number> {
  const input = textFlag(flags, 'in', 'final.json');
  const out = textFlag(flags, 'out', 'movies.sql');
  const table = textFlag(flags, 'table', 'movies');
  const mergeFile = textFlag(flags, 'merge');

  const incoming = await readJson<MovieDraft[]>(input);
  const movies = mergeFile
    ? mergeWithExisting(incoming, await readJson<Movie[]>(mergeFile))
    : incoming;

  if (!/^[a-z_][a-z0-9_]*$/i.test(table)) {
    throw new Error(`表名不合法：${table}`);
  }

  const sql = buildSql(movies, table);
  await writeFile(out, sql, 'utf8');

  // 自检：同一个 id 出现两次会生成两条互相覆盖的 INSERT，等于白干一半
  const ids = movies.map((movie) => movie.id);
  const duplicateIds = dedupe(
    ids.filter((id, index) => ids.indexOf(id) !== index)
  );

  console.log(
    `已写入 ${out}：${movies.length} 部 / ${draftCount(movies)} 条线路` +
      (mergeFile ? `（已合并 ${mergeFile}）` : '')
  );
  if (duplicateIds.length > 0) {
    console.log(`重复 id：${duplicateIds.join('、')}`);
    return 1;
  }
  return 0;
}

// === 入口 ===

async function main(): Promise<number> {
  const [command = 'help', ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  if (command === 'help' || hasFlag(flags, 'help')) {
    console.log(USAGE);
    return 0;
  }

  switch (command) {
    case 'sources':
      return runSources(flags);
    case 'crawl':
      return runCrawl(flags);
    case 'verify':
      return runVerify(flags);
    case 'audit':
      return runAudit(flags);
    case 'sql':
      return runSql(flags);
    default:
      console.error(`未知命令：${command}\n`);
      console.log(USAGE);
      return 1;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(
      `\n执行失败：${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
  });

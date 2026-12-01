import { generateText } from 'ai';
import { getModel } from '@/lib/ai/model';
import { slugifyMovieId } from '@/lib/movies/collect';
import { createLogger } from '@/utils/logger';

const logger = createLogger('MovieId');

/** 翻译用的小模型；只翻片名，不需要推理能力 */
const TRANSLATE_MODEL = 'deepseek-flash';

type DraftLike = { id: string; title: string; year: string };

/** 从模型回复里抠出 JSON 对象；夹带 ```json 包裹也能处理 */
function parseTitleMapping(text: string): Record<string, string> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return {};

  const parsed = JSON.parse(text.slice(start, end + 1)) as Record<
    string,
    unknown
  >;
  return Object.fromEntries(
    Object.entries(parsed)
      .filter(([, value]) => typeof value === 'string')
      .map(([key, value]) => [key, value as string])
  );
}

/**
 * 中文片名生成的 id 会退回 movie-年份-hash，不可读也不好分享。
 * 这里让 DeepSeek 翻出官方英文片名，重写成 resident-evil-extinction-2007 这样的 slug。
 * 已经是英文 slug 的 draft 不动；翻译失败或结果不含字母时保留原 id。
 */
export async function applyEnglishMovieIds<T extends DraftLike>(
  drafts: T[]
): Promise<T[]> {
  const pending = drafts.filter((draft) => draft.id.startsWith('movie-'));
  if (pending.length === 0) return drafts;

  const titles = Array.from(new Set(pending.map((draft) => draft.title)));

  let mapping: Record<string, string> = {};
  try {
    const { text } = await generateText({
      model: getModel('deepseek', TRANSLATE_MODEL),
      temperature: 0,
      maxOutputTokens: 400,
      prompt: [
        '把下面的中文影视片名翻译成官方英文片名（英文原版名，不要拼音、不要直译、不要加年份）。',
        '只输出一个 JSON 对象：键是原中文名，值是英文片名；不要 markdown，不要解释。',
        '片名：',
        ...titles.map((title) => `- ${title}`),
      ].join('\n'),
    });
    mapping = parseTitleMapping(text);
  } catch (error) {
    logger.warn('翻译英文片名失败，保留 hash id', {
      error: error instanceof Error ? error.message : String(error),
    });
    return drafts;
  }

  const used = new Set(drafts.map((draft) => draft.id));
  return drafts.map((draft) => {
    if (!draft.id.startsWith('movie-')) return draft;

    const english = mapping[draft.title]?.trim();
    if (!english || !/[a-z]/i.test(english)) return draft;

    const base = slugifyMovieId(english, draft.year);
    let id = base;
    for (let index = 2; used.has(id); index += 1) id = `${base}-${index}`;
    used.add(id);
    return { ...draft, id };
  });
}

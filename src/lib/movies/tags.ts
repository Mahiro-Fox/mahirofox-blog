/**
 * 影视标签的归一化。
 *
 * 标签是前台筛选下拉的数据源。一旦库里同时存在「动作」和「动作片」，
 * 下拉里就会出现两个选项、各带一半片子——这不是数据脏，是语义重复。
 * 所以任何写库路径（采集导入 / 后台表单）都要先过一遍归一化：
 *   1. 别名表命中（动作片 → 动作、日本动漫 → 动画）；
 *   2. 通用后缀规则（已知类型字 + 「片」，如 惊悚片 → 惊悚）；
 *   3. 都不命中才当成新标签，且要能通过长度/黑名单校验。
 *
 * 归一化是「映射」不是「删减」：没见过的标签原样保留，否则新的类型词
 * （当年「特摄」也是新词）永远进不来。
 */

/** 库里认可的类型词。通用后缀规则只对这张表里的词生效，避免「纪录片 → 纪录」这种误伤 */
const GENRES = new Set([
  '动作',
  '冒险',
  '喜剧',
  '爱情',
  '科幻',
  '悬疑',
  '惊悚',
  '恐怖',
  '犯罪',
  '剧情',
  '动画',
  '奇幻',
  '战争',
  '历史',
  '传记',
  '灾难',
  '歌舞',
  '家庭',
  '儿童',
  '武侠',
  '古装',
  '运动',
  '音乐',
  '青春',
  '西部',
  '特摄',
  '纪录',
  '纪录片',
  '短片',
]);

/**
 * 同义标签别名。左边是源站/人工可能写出来的，右边是库里的规范写法。
 * 收录标准：只收「语义完全相同、只是写法不同」的，近义但不等价的（如 悬疑/惊悚）不合并。
 */
const TAG_ALIASES: Record<string, string> = {
  动作片: '动作',
  冒险片: '冒险',
  喜剧片: '喜剧',
  爱情片: '爱情',
  科幻片: '科幻',
  悬疑片: '悬疑',
  惊悚片: '惊悚',
  恐怖片: '恐怖',
  犯罪片: '犯罪',
  剧情片: '剧情',
  奇幻片: '奇幻',
  战争片: '战争',
  历史片: '历史',
  灾难片: '灾难',
  家庭片: '家庭',
  武侠片: '武侠',
  古装片: '古装',
  动画片: '动画',
  卡通: '动画',
  动漫: '动画',
  日本动漫: '动画',
  日漫: '动画',
  动画电影: '动画',
  记录片: '纪录片',
  纪实片: '纪录片',
  纪实: '纪录片',
  特摄片: '特摄',
  特摄剧: '特摄',
};

/** 这些不是类型，是内容载体/栏目名，出现时直接丢掉 */
const NON_GENRE_TAGS = new Set([
  '电影',
  '电视剧',
  '连续剧',
  '剧集',
  '综艺',
  '影视',
  '视频',
  '片',
  '其他',
]);

const MAX_TAG_LENGTH = 12;
const MAX_TAGS = 6;

/** 单个标签归一化：别名 → 规范类型词 → 「X片」通用后缀 */
export function normalizeTag(raw: string): string {
  const tag = (raw ?? '').replace(/[\s\u3000]+/g, '');
  if (!tag) return '';

  const alias = TAG_ALIASES[tag];
  if (alias) return alias;

  if (GENRES.has(tag)) return tag;

  // 通用后缀：只对已知类型字生效，「纪录片」这类本身就以「片」结尾的规范词不受影响
  if (tag.endsWith('片') && GENRES.has(tag.slice(0, -1))) {
    return tag.slice(0, -1);
  }
  if (tag.endsWith('剧') && GENRES.has(tag.slice(0, -1))) {
    return tag.slice(0, -1);
  }

  return tag;
}

export interface CanonicalTagsResult {
  /** 归一化、去重、限量后的标签，可直接写库 */
  tags: string[];
  /** 其中库内词表里没有的标签（会新增一个筛选项，值得人工复核） */
  fresh: string[];
}

/**
 * 按库内词表归一化一组标签。
 *
 * vocabulary 是库里的标签全集：归一化后若命中词表就沿用词表里的写法；
 * 命中不了的当作新标签，但要出现在 fresh 里让后台看见。
 */
export function canonicalizeTags(
  tags: string[],
  vocabulary: string[] = []
): CanonicalTagsResult {
  const known = new Set(vocabulary.map((tag) => tag.trim()).filter(Boolean));
  const result: string[] = [];
  const fresh: string[] = [];

  for (const raw of tags) {
    const tag = normalizeTag(raw);
    if (!tag) continue;
    if (NON_GENRE_TAGS.has(tag)) continue;
    if (tag.length > MAX_TAG_LENGTH) continue;
    if (result.includes(tag)) continue;

    result.push(tag);
    if (!known.has(tag)) fresh.push(tag);
    if (result.length >= MAX_TAGS) break;
  }

  return { tags: result, fresh };
}

/** 后台表单是逗号分隔文本，这里统一拆开（顺手兼容中文逗号/顿号） */
export function splitTagText(raw: string): string[] {
  return (raw ?? '')
    .split(/[,，、/|]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

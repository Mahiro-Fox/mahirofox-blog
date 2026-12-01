import { describe, expect, it } from 'vitest';
import {
  canonicalizeTags,
  normalizeTag,
  splitTagText,
} from '@/lib/movies/tags';

describe('normalizeTag', () => {
  it('同义别名映射到库里的规范写法', () => {
    expect(normalizeTag('动作片')).toBe('动作');
    expect(normalizeTag('动画片')).toBe('动画');
    expect(normalizeTag('日本动漫')).toBe('动画');
    expect(normalizeTag('记录片')).toBe('纪录片');
  });

  it('规范词原样保留，不会被「X片」规则砍掉', () => {
    expect(normalizeTag('科幻')).toBe('科幻');
    expect(normalizeTag('纪录片')).toBe('纪录片');
    expect(normalizeTag('短片')).toBe('短片');
  });

  it('未知类型词不做猜测', () => {
    expect(normalizeTag('黑色幽默')).toBe('黑色幽默');
  });

  it('去掉标签里的空白', () => {
    expect(normalizeTag(' 科幻 ')).toBe('科幻');
    expect(normalizeTag('动 作 片')).toBe('动作');
  });
});

describe('canonicalizeTags', () => {
  const vocabulary = ['科幻', '动作', '冒险', '特摄'];

  it('归一化后去重并保持原顺序', () => {
    const result = canonicalizeTags(
      ['科幻', '动作片', '冒险', '动作'],
      vocabulary
    );
    expect(result.tags).toEqual(['科幻', '动作', '冒险']);
    expect(result.fresh).toEqual([]);
  });

  it('词表里没有的标签记为新增，供后台提示复核', () => {
    const result = canonicalizeTags(['科幻', '黑色幽默'], vocabulary);
    expect(result.tags).toEqual(['科幻', '黑色幽默']);
    expect(result.fresh).toEqual(['黑色幽默']);
  });

  it('丢掉载体类词和过长的标签', () => {
    const result = canonicalizeTags(
      ['电影', '这是一个特别特别长的标签名称', '冒险'],
      vocabulary
    );
    expect(result.tags).toEqual(['冒险']);
  });

  it('最多保留 6 个标签', () => {
    const result = canonicalizeTags(
      ['科幻', '动作', '冒险', '悬疑', '惊悚', '恐怖', '犯罪', '剧情'],
      vocabulary
    );
    expect(result.tags).toHaveLength(6);
    expect(result.tags[5]).toBe('恐怖');
  });

  it('没有词表时也能把同义写法归一', () => {
    const result = canonicalizeTags(['动作片', '动画片']);
    expect(result.tags).toEqual(['动作', '动画']);
    expect(result.fresh).toEqual(['动作', '动画']);
  });
});

describe('splitTagText', () => {
  it('兼容中英文逗号、顿号与竖线', () => {
    expect(splitTagText('动作, 科幻，冒险、悬疑|恐怖')).toEqual([
      '动作',
      '科幻',
      '冒险',
      '悬疑',
      '恐怖',
    ]);
  });
});

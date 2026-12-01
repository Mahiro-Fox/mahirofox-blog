import { describe, expect, it } from 'vitest';
import {
  collectMovieDrafts,
  normalizeTitle,
  parsePlayUrls,
  scoreMatch,
  slugifyMovieId,
} from '@/lib/movies/collect';

describe('slugifyMovieId', () => {
  it('英文标题用 slug + 年份', () => {
    expect(slugifyMovieId('Interstellar', '2014')).toBe('interstellar-2014');
  });

  it('官方英文片名去标点后拼年份', () => {
    expect(slugifyMovieId('Resident Evil: Extinction', '2007')).toBe(
      'resident-evil-extinction-2007'
    );
  });

  it('纯中文标题落成 movie-年份-hash', () => {
    expect(slugifyMovieId('星际穿越', '2014')).toMatch(
      /^movie-2014-[0-9a-f]{6}$/
    );
  });
});

describe('normalizeTitle', () => {
  it('去掉标点、清晰度与语言标记', () => {
    expect(normalizeTitle('《星际穿越》（HD中字）')).toBe('星际穿越');
    expect(normalizeTitle('Interstellar 蓝光')).toBe('INTERSTELLAR');
  });
});

describe('parsePlayUrls', () => {
  it('只保留 m3u8，丢弃 mp4 与其他格式', () => {
    const lines = parsePlayUrls(
      '正片$https://a.com/1.m3u8#预告$https://a.com/t.mp4$$$线路2$https://b.com/2.m3u8#花絮$https://b.com/x.flv'
    );
    expect(lines.map((line) => line.url)).toEqual([
      'https://a.com/1.m3u8',
      'https://b.com/2.m3u8',
    ]);
  });
});

describe('scoreMatch', () => {
  const target = { title: '星际穿越', year: '2014', alt: ['Interstellar'] };

  it('同名同年得 100 分', () => {
    expect(scoreMatch(target, { name: '星际穿越', year: '2014' })).toBe(100);
  });

  it('版本标记不影响命中（普通话版 / 蓝光）', () => {
    expect(
      scoreMatch(target, { name: '星际穿越(普通话版)', year: '2014' })
    ).not.toBeNull();
    expect(
      scoreMatch(target, { name: '星际穿越 蓝光', year: '2014' })
    ).not.toBeNull();
  });

  it('年份差超过 1 年直接拒绝', () => {
    expect(scoreMatch(target, { name: '星际穿越', year: '2002' })).toBeNull();
  });

  it('衍生物 / 纪录片不算同一部（后缀超过 2 字且不是版本标记）', () => {
    expect(
      scoreMatch(target, { name: '星际穿越中的科学', year: '2014' })
    ).toBeNull();
  });

  it('续集序号不能被吞掉', () => {
    const maze = { title: '移动迷宫', year: '2014' };
    expect(scoreMatch(maze, { name: '移动迷宫2', year: '2015' })).toBeNull();
  });

  it('解说 / 预告直接拒绝', () => {
    expect(
      scoreMatch(target, { name: '星际穿越 解说', year: '2014' })
    ).toBeNull();
  });
});

// 真打网络的链路自检，只在需要人工核对采集源可用性时手动打开
describe.skip('collectMovieDrafts (live)', () => {
  it('能采到线路并完成粗筛', async () => {
    const result = await collectMovieDrafts({
      title: '星际穿越',
      year: '2014',
      alt: ['Interstellar'],
    });
    expect(result.okSources).toBeGreaterThan(0);
    expect(result.drafts.length).toBeGreaterThan(0);
    expect(result.drafts[0].sources.length).toBeGreaterThan(0);
  }, 120_000);
});

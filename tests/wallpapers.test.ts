import { expect, it, vi } from 'vitest';
import { listR2Objects } from '@/lib/cloudflare/r2';
import { listSpineCharacters, listWallpapers } from '@/lib/content/wallpapers';

vi.mock('@/config/env', () => ({
  UPLOADS_ORIGIN: 'https://static.example.org',
}));
vi.mock('@/lib/cloudflare/r2', () => ({
  listR2Objects: vi.fn(),
}));

it('从一级目录提取角色名，预览和入口使用同一编码路径', async () => {
  vi.mocked(listR2Objects).mockResolvedValueOnce(
    ['2940259847-玛丽-运动服 #1', '123', '123-', 'assets'].map((folder) => ({
      key: 'uploads/wallpapers/' + folder + '/wallpaper.json',
      size: 1,
      lastModified: new Date(0),
    }))
  );
  const wallpapers = await listWallpapers();
  expect(listR2Objects).toHaveBeenCalledWith('uploads/wallpapers/');
  const base =
    'https://static.example.org/uploads/wallpapers/2940259847-%E7%8E%9B%E4%B8%BD-%E8%BF%90%E5%8A%A8%E6%9C%8D%20%231';
  expect(wallpapers).toEqual([
    {
      id: '2940259847',
      name: '玛丽-运动服 #1',
      preview: `${base}/preview.gif`,
      base: `${base}/`,
    },
  ]);
});

it('播放器列举文件版本并忽略不含模型配置的旧目录', async () => {
  const prefix = 'uploads/wallpapers/2940259847-玛丽/';
  vi.mocked(listR2Objects).mockResolvedValueOnce(
    [
      prefix + 'wallpaper.json',
      prefix + 'models/2k/test.png',
      prefix + 'models/4k/test.png',
      prefix + 'audio/voices/1-1.ogg',
      'uploads/wallpapers/123-旧版/index.html',
    ].map((key, i) => ({ key, size: i + 1, lastModified: new Date(1000) }))
  );
  const items = await listSpineCharacters();
  expect(items).toHaveLength(1);
  expect(items[0].versions).toEqual({
    'wallpaper.json': '1000-1',
    'models/2k/test.png': '1000-2',
    'models/4k/test.png': '1000-3',
    'audio/voices/1-1.ogg': '1000-4',
  });
});

it('R2 目录为空时不使用本地副本', async () => {
  vi.mocked(listR2Objects).mockResolvedValueOnce([]);
  expect(await listWallpapers()).toEqual([]);
});

it('汇总页和播放器只识别新清单并忽略历史文件', async () => {
  const prefix = 'uploads/wallpapers/1-星野/';
  const files = [
    'wallpaper.json',
    'preview.gif',
    'models/2k/home.skel',
    'audio/bgm.mp3',
    'audio/voices/1.ogg',
    'effects/trail.png',
    'subtitles/cn.json',
  ];
  const keys = [
    ...files,
    'loadJson.json',
    'sound/Theme.wav',
    '2k/home.skel',
  ].map((file) => prefix + file);
  keys.push('uploads/wallpapers/2-光/loadJson.json');
  vi.mocked(listR2Objects).mockResolvedValue(
    keys.map((key) => ({ key, size: 4, lastModified: new Date(1000) }))
  );
  const items = await listSpineCharacters();
  expect(items.map((item) => item.id)).toEqual(['1']);
  expect((await listWallpapers()).map((item) => item.id)).toEqual(['1']);
  expect(Object.keys(items[0].versions)).toEqual(files);
});

import { expect, it, vi } from 'vitest';
import { listR2DirectoryContents, listR2Objects } from '@/lib/cloudflare/r2';
import { listSpineCharacters, listWallpapers } from '@/lib/content/wallpapers';

vi.mock('@/config/env', () => ({
  UPLOADS_ORIGIN: 'https://static.example.org',
}));
vi.mock('@/lib/cloudflare/r2', () => ({
  listR2DirectoryContents: vi.fn(),
  listR2Objects: vi.fn(),
}));

it('从一级目录提取角色名，预览和入口使用同一编码路径', async () => {
  vi.mocked(listR2DirectoryContents).mockResolvedValueOnce({
    files: [],
    directories: [
      'uploads/wallpapers/2940259847-玛丽-运动服 #1/',
      'uploads/wallpapers/123/',
      'uploads/wallpapers/123-/',
      'uploads/wallpapers/assets/',
    ],
  });
  const wallpapers = await listWallpapers();
  expect(listR2DirectoryContents).toHaveBeenCalledWith('uploads/wallpapers/');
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
      prefix + 'loadJson.json',
      prefix + '2k/test.png',
      prefix + '4k/test.png',
      prefix + '1-1.wav.ogg',
      'uploads/wallpapers/123-旧版/index.html',
    ].map((key, i) => ({ key, size: i + 1, lastModified: new Date(1000) }))
  );
  const items = await listSpineCharacters();
  expect(items).toHaveLength(1);
  expect(items[0].versions).toEqual({
    'loadJson.json': '1000-1',
    '2k/test.png': '1000-2',
    '4k/test.png': '1000-3',
    '1-1.wav.ogg': '1000-4',
  });
});

it('R2 目录为空时不使用本地副本', async () => {
  vi.mocked(listR2DirectoryContents).mockResolvedValueOnce({
    files: [],
    directories: [],
  });
  expect(await listWallpapers()).toEqual([]);
});

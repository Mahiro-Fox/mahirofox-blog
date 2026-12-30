import { expect, it, vi } from 'vitest';
import { GET } from '@/app/next-api/spine/route';
import { animationPair } from '@/components/spine/animation';
import { readUploadFile } from '@/lib/storage/uploads';
import { dialogueMap } from '../scripts/wallpaper-source';

vi.mock('@/lib/storage/uploads', () => ({ readUploadFile: vi.fn() }));

it('兼容玛丽和小雪的摸头动作名称', () => {
  for (const name of ['Pat_01', 'Pat_01_A', 'Pat_01_M']) {
    expect(animationPair(name)).toEqual(['Pat_01_A', 'Pat_01_M']);
  }
});

it('台词按语言分段，跳过 Talk 事件并保留换行', () => {
  const text = ['jp1', 'jp2', '第一句', '第二句<br>下一行', 'en1', 'en2'].join(
    '\r\n'
  );
  const names = ['voice1', 'Talk', 'voice2'];
  const lines = dialogueMap(text, names, 'ch');
  expect(lines.get('voice2')).toBe('第二句\n下一行');
  expect(lines.has('Talk')).toBe(false);
  expect(dialogueMap(text, names, 'en').get('voice1')).toBe('en1');
});

function request(key: string) {
  return GET(
    new Request(
      'https://example.org/next-api/spine?' + new URLSearchParams({ key })
    )
  );
}

it.each([
  'uploads/wallpapers/1-玛丽/index.html',
  'uploads/wallpapers/1-玛丽/loadJson.json',
  'uploads/wallpapers/1-玛丽/2k/home.skel',
  'uploads/wallpapers/1-玛丽/sound/Theme.wav',
  'uploads/wallpapers/1-玛丽/BGM.wav',
  'uploads/wallpapers/1-玛丽/serifu.txt',
  'uploads/wallpapers/1-玛丽/trail.png',
  'uploads/wallpapers/1-玛丽/2k/../model.skel',
  'uploads/wallpapers/1-玛丽/assets/main.js',
  'uploads/wallpapers/1-玛丽/project.json',
  'uploads/wallpapers/1-玛丽/models/2k/../2k/test.png',
  'uploads/wallpapers/1-玛丽/subtitles/../../data.json',
  'uploads/wallpapers/1-玛丽/audio/voices/a.js',
  'uploads/wallpapers/1-玛丽/../BGM.wav',
  'uploads/wallpapers/1-玛丽/assets/1.wav.ogg',
  'uploads/other/1-玛丽/2k/a.png',
])('同源读取拒绝非模型资源 %s', async (key) => {
  expect((await request(key)).status).toBe(400);
  expect(readUploadFile).not.toHaveBeenCalled();
});

it('按原始中文目录名读取骨骼二进制内容', async () => {
  const key = 'uploads/wallpapers/2940259847-玛丽/models/2k/CH0186_home.skel';
  vi.mocked(readUploadFile).mockResolvedValueOnce(Buffer.from([0, 255]));
  const res = await request(key);
  expect(readUploadFile).toHaveBeenCalledWith(key);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(
    new Uint8Array([0, 255])
  );
});

it.each([
  'effects/default-bundle.json',
  'effects/revoltfx-spritesheet.json',
  'effects/revoltfx-spritesheet.png',
  'effects/trail.png',
  'preview.gif',
  'wallpaper.json',
  'models/2k/test.skel',
  'models/4k/test.atlas',
  'models/8k/test_2.png',
  'audio/bgm.ogg',
  'audio/voices/1-1.mp3',
  'subtitles/cn.json',
  'audio/voices/line.wav',
])('支持同源加载特效、预览和音频资源 %s', async (file) => {
  const key = 'uploads/wallpapers/2940259847-玛丽/' + file;
  vi.mocked(readUploadFile).mockResolvedValueOnce(Buffer.from([1]));
  const response = await request(key);
  expect(response.status).toBe(200);
  expect(readUploadFile).toHaveBeenLastCalledWith(key);
});

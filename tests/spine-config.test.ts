import { expect, it } from 'vitest';
import { eventPair } from '@/components/spine/interaction';
import { atlasPages, availableQualities } from '@/lib/content/wallpaper-files';
import { wallpaperSchema } from '@/lib/content/wallpaper-schema';
import { parseSourceConfig } from '../scripts/wallpaper-source';

it('旧版多层壁纸按模型名关联入场动画和层级', () => {
  const config = parseSourceConfig({
    fileNames: ['main', 'background'],
    indexs: [2],
    animationIndex: [
      { name: 'background', animationName: 'Background' },
      { name: 'main', animationName: 'Start_Idle_01' },
    ],
  });
  expect(config.models).toEqual([
    {
      skel: 'main.skel',
      atlas: 'main.atlas',
      intro: 'Start_Idle_01',
      zIndex: 2,
    },
    {
      skel: 'background.skel',
      atlas: 'background.atlas',
      intro: 'Background',
      zIndex: -1,
    },
  ]);
  expect(config.idle).toBe('Idle_01');
});

const settings = {
  version: 5,
  skel: 'role.skel',
  atlas: 'role.atlas',
  eyeTouch: 'Touch_Me',
  idol: 'idle',
  startAnimation: 'login',
  x: 833,
  y: 1060,
  scale: 0.38,
};
it('V5 保留自定义动画、热区和带扩展名的字幕键', () => {
  const config = parseSourceConfig({
    SettingModel: settings,
    EventInfos: [
      {
        BoneName: 'role_142',
        Width: 600,
        Height: 600,
        Animations: ['hand'],
        ClickType: 'click',
        AnimationIndex: 10,
      },
    ],
    AnimationsTexts: { 中文: { '5.wav': '台词' } },
  });
  expect(config.idle).toBe('idle');
  expect(config.models[0].intro).toBe('login');
  expect(config.v5?.events[0].AnimationIndex).toBe(10);
  expect(config.v5?.subtitles['中文']['5.wav']).toBe('台词');
  expect(eventPair('hand')).toEqual(['hand', 'hanA']);
  expect(eventPair('Talk_01_M')).toEqual(['Talk_01_M', 'Talk_01_A']);
});

it('拒绝 V5 的跨目录资源引用', () => {
  expect(() =>
    parseSourceConfig({ SettingModel: { ...settings, skel: '../role.skel' } })
  ).toThrow();
});
it('播放器拒绝转换前的两种配置', () => {
  expect(wallpaperSchema.safeParse({ SettingModel: settings }).success).toBe(
    false
  );
  expect(
    wallpaperSchema.safeParse({ fileNames: ['main'], animationIndex: [] })
      .success
  ).toBe(false);
});

it('转换与播放按顺序读取多页图集，不重复加载同名贴图', () => {
  expect(
    atlasPages(
      'body.png\r\nsize: 512,512\r\n\r\nhair_2.png\nbody.png\n../bad.png'
    )
  ).toEqual(['body.png', 'hair_2.png']);
});

it('分辨率列表排除缺失图集或贴图的目录', () => {
  expect(
    availableQualities({
      'models/2k/home.skel': '1-2',
      'models/2k/home.atlas': '1-3',
      'models/2k/home.png': '1-4',
      'models/4k/home.skel': '1-2',
      'models/4k/home.atlas': '1-3',
      'models/8k/home.skel': '1-2',
      'models/8k/home.png': '1-4',
    })
  ).toEqual(['2k']);
});

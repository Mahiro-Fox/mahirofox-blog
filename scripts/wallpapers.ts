// pnpm wallpapers：只读取 public/wallpapers，每次在独立目录中生成一批可上传的角色。
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as spine42 from '@esotericsoftware/spine-pixi-v7';
import { TextureAtlas, TextureAtlasRegion } from '@pixi-spine/base';
import * as spine38 from '@pixi-spine/runtime-3.8';
import * as spine41 from '@pixi-spine/runtime-4.1';
import { Texture } from 'pixi.js';
import {
  wallpaperSchema,
  type ModelSource,
  type Wallpaper,
} from '../src/components/spine/config';
import { dialogueMap, parseSourceConfig } from './wallpaper-source';

const root = resolve('public/wallpapers');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = resolve('wallpapers-export', stamp, 'wallpapers');
const languages: Record<string, string> = {
  中文: 'cn',
  English: 'en',
  日本語: 'jp',
  'Tiếng Việt': 'vi',
  'Tiếng việt': 'vi',
  Русский: 'ru',
};

function write(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
}

function runtime(bytes: Buffer) {
  const version = bytes
    .subarray(0, 64)
    .toString('latin1')
    .match(/(3\.8|4\.[12])\.\d+/)?.[1];
  return wallpaperSchema.shape.runtime.parse(version);
}

// 只读事件表。旧运行库要求提供纹理区域，不需要在 Node 中解码贴图或创建 WebGL。
function readEvents(dir: string, model: ModelSource) {
  const bytes = readFileSync(join(dir, model.skel));
  const version = runtime(bytes);
  if (version === '4.2') {
    const atlas = new spine42.TextureAtlas(
      readFileSync(join(dir, model.atlas), 'utf8')
    );
    const reader = new spine42.SkeletonBinary(
      new spine42.AtlasAttachmentLoader(atlas)
    );
    return reader.readSkeletonData(new Uint8Array(bytes)).events;
  }
  const atlas = new TextureAtlas();
  const region = new TextureAtlasRegion();
  region.texture = Texture.EMPTY;
  atlas.findRegion = () => region;
  const reader =
    version === '3.8'
      ? new spine38.SkeletonBinary(new spine38.AtlasAttachmentLoader(atlas))
      : new spine41.SkeletonBinary(new spine41.AtlasAttachmentLoader(atlas));
  return reader.readSkeletonData(new Uint8Array(bytes)).events;
}

function audioExtension(bytes: Buffer) {
  const header = bytes.toString('latin1', 0, 4);
  if (header === 'OggS') return 'ogg';
  if (header === 'RIFF') return 'wav';
  if (
    header.startsWith('ID3') ||
    (bytes[0] === 255 && (bytes[1] & 224) === 224)
  )
    return 'mp3';
  throw new Error('无法识别的音频格式');
}

function convert(folder: string) {
  const match = /^(\d+)-(.+)$/.exec(folder);
  if (!match) throw new Error('目录名必须为 id-name');
  const [, id, name] = match;
  const source = join(root, folder),
    target = join(output, folder);
  const config = parseSourceConfig(
    JSON.parse(
      readFileSync(join(source, 'loadJson.json'), 'utf8').replace(/^\uFEFF/, '')
    )
  );
  const { models, v5, legacy } = config;
  const copy = (file: string, to = file) => {
    const dest = join(target, to);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(source, file), dest, constants.COPYFILE_EXCL);
  };
  copy('preview.gif');
  const qualityDirs = ['2k', '4k', '8k'].filter((q) =>
    models.every(
      (m) =>
        existsSync(join(source, q, m.skel)) &&
        existsSync(join(source, q, m.atlas))
    )
  );
  if (!qualityDirs.length) throw new Error('无完整骨骼和图集');
  const primary = join(source, qualityDirs[0]);
  const version = runtime(readFileSync(join(primary, models[0].skel)));
  for (const q of qualityDirs) {
    const files = new Set<string>();
    for (const m of models) {
      files.add(m.skel);
      files.add(m.atlas);
      const pages = readFileSync(join(source, q, m.atlas), 'utf8')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => /^[\w-]+\.png$/i.test(s));
      if (!pages.length) throw new Error('图集没有贴图 ' + m.atlas);
      pages.forEach((file) => files.add(file));
    }
    for (const file of files) copy(q + '/' + file, 'models/' + q + '/' + file);
  }
  for (const file of [
    'default-bundle.json',
    'revoltfx-spritesheet.json',
    'revoltfx-spritesheet.png',
    'trail.png',
  ]) {
    if (existsSync(join(source, file))) copy(file, 'effects/' + file);
  }
  const audio: Wallpaper['audio'] = { voices: {} };
  function audioCopy(file: string, stem: string) {
    const ext = audioExtension(readFileSync(join(source, file)));
    const destination = 'audio/' + stem + '.' + ext;
    copy(file, destination);
    return destination;
  }
  const bgm = v5 ? 'BGM.wav' : 'sound/Theme.wav';
  if (existsSync(join(source, bgm))) audio.bgm = audioCopy(bgm, 'bgm');
  const events = readEvents(primary, models[0]).filter(
    (e) => e.name !== 'Talk'
  );
  const paths = new Map<string, string>();
  for (const event of events) {
    const file = v5 ? event.audioPath : event.name.split('/').pop() + '.wav';
    if (!file || !/^([\w-]+)(?:\.wav)?\.(wav|ogg|mp3)$/i.test(file)) continue;
    const relative = (v5 ? '' : 'sound/') + file;
    if (!existsSync(join(source, relative))) continue;
    const stem = file.split('.')[0];
    if (!paths.has(file))
      paths.set(file, audioCopy(relative, 'voices/' + stem));
    audio.voices[event.name] = paths.get(file)!;
  }
  const subtitles: string[] = [];
  function saveLines(lang: string, lines: Record<string, string>) {
    if (!Object.values(lines).some((s) => s.trim())) return;
    write(join(target, 'subtitles', lang + '.json'), lines);
    subtitles.push(lang);
  }
  if (v5) {
    for (const [key, lines] of Object.entries(v5.subtitles)) {
      if (!languages[key]) throw new Error('未映射的字幕语言 ' + key);
      saveLines(languages[key], lines);
    }
  } else if (events.length && existsSync(join(source, 'serifu.txt'))) {
    const text = readFileSync(join(source, 'serifu.txt'), 'utf8');
    const names = events.map((e) => e.name);
    for (const code of ['jp', 'ch', 'en', 'th', 'kr', 'vi', 'ru']) {
      if (code !== 'ch' && !legacy?.language.includes(code)) continue;
      saveLines(
        code === 'ch' ? 'cn' : code,
        Object.fromEntries(dialogueMap(text, names, code))
      );
    }
  }
  const manifest = wallpaperSchema.parse({
    version: 1,
    id,
    name,
    runtime: version,
    models,
    idle: config.idle,
    background: config.bgString,
    tracking: { bone: config.touchbone, radius: config.eyeRadius },
    layout: v5?.settings,
    interactions: v5?.events ?? [],
    gestures: legacy,
    effects: { particle: config.particle },
    audio,
    subtitles,
  });
  write(join(target, 'wallpaper.json'), manifest);
  console.log(
    folder,
    version,
    qualityDirs.join('/'),
    paths.size + ' 条语音',
    subtitles.join('/')
  );
}

const folders = readdirSync(root, { withFileTypes: true }).filter(
  (d) => d.isDirectory() && /^\d+-/.test(d.name)
);
if (!folders.length) throw new Error('未找到角色目录');
for (const folder of folders) {
  try {
    convert(folder.name);
  } catch (error) {
    throw new Error('转换失败 ' + folder.name, { cause: error });
  }
}
console.log('已转换', folders.length, '个角色，上传目录', output);

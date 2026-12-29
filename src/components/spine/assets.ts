import { TextureAtlas } from '@pixi-spine/base';
import { BaseTexture } from 'pixi.js';
import { z } from 'zod';
import { createSpineReader, type SpineSource } from './cache';

const fileName = z.string().regex(/^[\w-]+$/);
const configSchema = z.object({
  fileNames: z.array(fileName).nonempty(),
  animationIndex: z.array(
    z.object({ name: fileName, animationName: z.string() })
  ),
  indexs: z.array(z.number()).default([]),
  touchbone: z.string().default('Touch_Eye'),
  eyeRadius: z.number().positive().default(17),
  headAnimation: z.string().default('Pat_01'),
  headAnimationEnd: z.string().default('PatEnd_01'),
  bgString: z.string().optional(),
  talkMax: z.number().int().positive().default(5),
  language: z.array(z.string()).default([]),
  particle: z
    .object({
      particleName: z.string(),
      autoPlay: z.boolean(),
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .optional(),
});

export type Quality = '2k' | '4k' | '8k';
export type ParticleConfig = z.infer<typeof configSchema>['particle'];
export type Model = Awaited<ReturnType<typeof parseModel>>;

async function parseModel(bytes: Uint8Array, atlas: TextureAtlas) {
  // 3.8 的哈希是变长字符串，4.1 的哈希固定占 8 字节。
  const header = new TextDecoder().decode(bytes.subarray(0, 64));
  if (header.includes('4.1.')) {
    const { Spine, SkeletonBinary, AtlasAttachmentLoader } = await import(
      '@pixi-spine/runtime-4.1'
    );
    const reader = new SkeletonBinary(new AtlasAttachmentLoader(atlas));
    return new Spine(reader.readSkeletonData(bytes));
  }
  if (!header.includes('3.8.')) throw new Error('不支持的 Spine 版本');
  const { Spine, SkeletonBinary, AtlasAttachmentLoader } = await import(
    '@pixi-spine/runtime-3.8'
  );
  const reader = new SkeletonBinary(new AtlasAttachmentLoader(atlas));
  return new Spine(reader.readSkeletonData(bytes));
}

export function sceneAssets(
  source: SpineSource,
  signal: AbortSignal,
  refresh: boolean
) {
  const textures = new Set<BaseTexture>();
  const readBlob = createSpineReader(source, signal, refresh);
  const audioUrls = new Map<string, string>();
  const dispose = () => {
    for (const url of audioUrls.values()) URL.revokeObjectURL(url);
    audioUrls.clear();
    for (const texture of textures) texture.destroy();
    textures.clear();
  };

  async function read(file: string) {
    return new Response(await readBlob(file));
  }

  async function audio(file: string) {
    const existing = audioUrls.get(file);
    if (existing) return existing;
    const blob = await readBlob('sound/' + file + '.wav');
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    audioUrls.set(file, url);
    return url;
  }

  async function loadTexture(file: string) {
    const blob = await readBlob(file);
    const image = new Image();
    const url = URL.createObjectURL(blob);
    try {
      image.src = url;
      await image.decode();
      signal.throwIfAborted();
      const texture = new BaseTexture(image);
      textures.add(texture);
      return texture;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function loadModel(name: string, quality: Quality) {
    const path = quality + '/' + name;
    const [data, text] = await Promise.all([
      read(path + '.skel').then((r) => r.arrayBuffer()),
      read(path + '.atlas').then((r) => r.text()),
    ]);
    // atlas 可以包含多张贴图，按页名加载，保留运行库自己的区域解析。
    const pages = new Map<string, BaseTexture>();
    const files = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => /^[\w-]+\.png$/i.test(line));
    await Promise.all(
      [...new Set(files)].map(async (file) => {
        pages.set(file, await loadTexture(quality + '/' + file));
      })
    );
    signal.throwIfAborted();
    const atlas = new TextureAtlas(text, (file, done) => {
      const page = pages.get(file);
      if (!page) throw new Error('缺少图集纹理 ' + file);
      done(page);
    });
    return parseModel(new Uint8Array(data), atlas);
  }

  return {
    config: async () =>
      configSchema.parse(await (await read('loadJson.json')).json()),
    subtitles: async () => (await read('serifu.txt')).text(),
    read,
    audio,
    dispose,
    loadTexture,
    loadModel,
  };
}

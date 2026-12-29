import { BaseTexture } from 'pixi.js';
import { createSpineReader, type SpineSource } from './cache';
import { parseConfig, type ModelSource } from './config';
import { parseModel } from './runtime';

export type Quality = '2k' | '4k' | '8k';

async function audioBlob(blob: Blob) {
  // 部分壁纸沿用 wav 文件名，但实际封装为 Ogg 或 MP3。
  const bytes = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  const mime =
    header === 'OggS'
      ? 'audio/ogg'
      : header === 'RIFF'
        ? 'audio/wav'
        : header.startsWith('ID3') ||
            (bytes[0] === 255 && (bytes[1] & 224) === 224)
          ? 'audio/mpeg'
          : blob.type;
  return mime === blob.type ? blob : blob.slice(0, blob.size, mime);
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
    if (
      !/^(?:sound\/)?[\w-]+(?:\.wav(?:\.ogg)?|\.ogg)$/i.test(file) ||
      !source.versions[file]
    )
      throw new Error('找不到壁纸音频 ' + file);
    const blob = await audioBlob(await readBlob(file));
    signal.throwIfAborted();
    if (audioUrls.has(file)) return audioUrls.get(file)!;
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

  async function loadModel(model: ModelSource, quality: Quality) {
    const path = quality + '/';
    const [data, text] = await Promise.all([
      read(path + model.skel).then((r) => r.arrayBuffer()),
      read(path + model.atlas).then((r) => r.text()),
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
    return parseModel(new Uint8Array(data), text, pages, signal);
  }

  return {
    config: async () => parseConfig(await (await read('loadJson.json')).json()),
    has: (file: string) => Boolean(source.versions[file]),
    subtitles: async () => (await read('serifu.txt')).text(),
    read,
    audio,
    dispose,
    loadTexture,
    loadModel,
  };
}

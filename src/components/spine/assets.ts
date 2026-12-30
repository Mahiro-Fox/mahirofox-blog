import { BaseTexture } from 'pixi.js';
import { z } from 'zod';
import { createSpineReader, type SpineSource } from './cache';
import { wallpaperSchema, type ModelSource } from './config';
import type { LoadProgress } from './loading';
import { parseModel } from './runtime';
import { isAudioFile } from './voice-preload';

export type Quality = '2k' | '4k' | '8k';

export function sceneAssets(
  source: SpineSource,
  signal: AbortSignal,
  refresh: boolean,
  progress: LoadProgress
) {
  const textures = new Set<BaseTexture>();
  const readBlob = createSpineReader(source, signal, refresh, progress);
  const audioUrls = new Set<string>();
  const audioRequests = new Map<string, Promise<string>>();
  const dispose = () => {
    for (const url of audioUrls.values()) URL.revokeObjectURL(url);
    audioUrls.clear();
    audioRequests.clear();
    for (const texture of textures) texture.destroy();
    textures.clear();
  };

  async function read(file: string) {
    return new Response(await readBlob(file));
  }

  async function loadAudio(file: string) {
    if (!isAudioFile(file) || !source.versions[file])
      throw new Error('找不到壁纸音频 ' + file);
    const blob = await readBlob(file);
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    audioUrls.add(url);
    return url;
  }

  // 超时后可能有仍在下载的语音，互动事件与预加载共用同一次请求。
  function audio(file: string) {
    const existing = audioRequests.get(file);
    if (existing) return existing;
    const request = loadAudio(file).catch((error) => {
      audioRequests.delete(file);
      throw error;
    });
    audioRequests.set(file, request);
    return request;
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
    const path = `models/${quality}/`;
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
        pages.set(file, await loadTexture(path + file));
      })
    );
    signal.throwIfAborted();
    return parseModel(new Uint8Array(data), text, pages, signal);
  }

  return {
    config: async () =>
      wallpaperSchema.parse(await (await read('wallpaper.json')).json()),
    has: (file: string) => Boolean(source.versions[file]),
    lines: async (language: string) =>
      z
        .record(z.string(), z.string())
        .parse(await (await read('subtitles/' + language + '.json')).json()),
    effects: {
      has: (file: string) => Boolean(source.versions['effects/' + file]),
      read: (file: string) => read('effects/' + file),
      loadTexture: (file: string) => loadTexture('effects/' + file),
    },
    audio,
    dispose,
    loadModel,
  };
}

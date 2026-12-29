import { TextureAtlas } from '@pixi-spine/base';
import type { BaseTexture } from 'pixi.js';

export type Model = Awaited<ReturnType<typeof parseModel>>;

export async function parseModel(
  bytes: Uint8Array,
  text: string,
  pages: Map<string, BaseTexture>,
  signal: AbortSignal
) {
  const texture = (name: string) => {
    const page = pages.get(name);
    if (!page) throw new Error('缺少图集纹理 ' + name);
    return page;
  };
  const header = new TextDecoder().decode(bytes.subarray(0, 64));
  if (header.includes('4.2.')) {
    const runtime = await import('@esotericsoftware/spine-pixi-v7');
    signal.throwIfAborted();
    const atlas = new runtime.TextureAtlas(text);
    for (const page of atlas.pages)
      page.setTexture(runtime.SpineTexture.from(texture(page.name)));
    const reader = new runtime.SkeletonBinary(
      new runtime.AtlasAttachmentLoader(atlas)
    );
    const skeletonData = reader.readSkeletonData(bytes);
    return new runtime.Spine({ skeletonData, autoUpdate: false });
  }
  const atlas = new TextureAtlas(text, (file, done) => done(texture(file)));
  if (header.includes('4.1.')) {
    const { Spine, SkeletonBinary, AtlasAttachmentLoader } = await import(
      '@pixi-spine/runtime-4.1'
    );
    signal.throwIfAborted();
    const reader = new SkeletonBinary(new AtlasAttachmentLoader(atlas));
    return new Spine(reader.readSkeletonData(bytes));
  }
  if (!header.includes('3.8.')) throw new Error('不支持的 Spine 版本');
  const { Spine, SkeletonBinary, AtlasAttachmentLoader } = await import(
    '@pixi-spine/runtime-3.8'
  );
  signal.throwIfAborted();
  const reader = new SkeletonBinary(new AtlasAttachmentLoader(atlas));
  return new Spine(reader.readSkeletonData(bytes));
}

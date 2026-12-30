export const qualities = ['2k', '4k', '8k'] as const;
export type Quality = (typeof qualities)[number];
export const musicPath = /^audio\/bgm\.(?:wav|ogg|mp3)$/;
export const voicePath = /^audio\/voices\/[\w-]+\.(?:wav|ogg|mp3)$/;

// R2 资源清单与同源代理共用同一套路径限制。
const files = [
  /^(?:wallpaper\.json|preview\.gif)$/,
  musicPath,
  voicePath,
  /^subtitles\/[a-z]{2}\.json$/,
  /^effects\/(?:trail\.png|default-bundle\.json|revoltfx-spritesheet\.(?:json|png))$/,
  /^models\/[248]k\/[\w-]+\.(?:skel|atlas|png)$/,
];
export function isWallpaperFile(file: string) {
  return files.some((pattern) => pattern.test(file));
}

// 导出和播放都按图集页名去重，多层模型可以共用贴图。
export function atlasPages(text: string) {
  const pages = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[\w-]+\.png$/i.test(line));
  return [...new Set(pages)];
}

export function availableQualities(versions: Record<string, string>) {
  const files = Object.keys(versions);
  return qualities.filter((quality) => {
    const models = files.filter((file) =>
      file.startsWith(`models/${quality}/`)
    );
    return ['.skel', '.atlas', '.png'].every((ext) =>
      models.some((file) => file.endsWith(ext))
    );
  });
}

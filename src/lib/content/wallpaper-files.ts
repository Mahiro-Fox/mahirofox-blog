// R2 资源清单与同源代理共用同一套路径限制。
const files = [
  /^(?:wallpaper\.json|preview\.gif)$/,
  /^audio\/(?:bgm|voices\/[\w-]+)\.(?:wav|ogg|mp3)$/,
  /^subtitles\/[a-z]{2}\.json$/,
  /^effects\/(?:trail\.png|default-bundle\.json|revoltfx-spritesheet\.(?:json|png))$/,
  /^models\/[248]k\/[\w-]+\.(?:skel|atlas|png)$/,
];
export function isWallpaperFile(file: string) {
  return files.some((pattern) => pattern.test(file));
}

import { UPLOADS_ORIGIN } from '@/config/env';
import { listR2Objects } from '@/lib/cloudflare/r2';
import { isWallpaperFile } from './wallpaper-files';

const PREFIX = 'uploads/wallpapers/';

function parseFolder(folder: string) {
  const match = /^(\d+)-([^/]+)$/.exec(folder);
  if (!match || !match[2].trim()) return null;
  const [, id, name] = match;
  const base = `${UPLOADS_ORIGIN}/${PREFIX}${encodeURIComponent(folder)}/`;
  return { id, name, base, preview: base + 'preview.gif' };
}

export async function listWallpapers() {
  const items = await listSpineCharacters();
  return items.map(({ id, name, base, preview }) => ({
    id,
    name,
    base,
    preview,
  }));
}

// 播放页一次列举对象元数据，避免按角色或文件逐个发请求检查版本。
export async function listSpineCharacters() {
  if (!UPLOADS_ORIGIN) return [];
  const objects = await listR2Objects(PREFIX);
  const folders = new Map<string, Record<string, string>>();
  for (const { key, lastModified, size } of objects) {
    const relative = key.slice(PREFIX.length);
    const slash = relative.indexOf('/');
    if (slash < 1) continue;
    const folder = relative.slice(0, slash);
    const file = relative.slice(slash + 1);
    if (!isWallpaperFile(file)) continue;
    const versions = folders.get(folder) ?? {};
    versions[file] = `${lastModified.getTime()}-${size}`;
    folders.set(folder, versions);
  }
  return Array.from(folders).flatMap(([folder, versions]) => {
    const character = parseFolder(folder);
    return character && versions['wallpaper.json']
      ? [{ ...character, versions }]
      : [];
  });
}

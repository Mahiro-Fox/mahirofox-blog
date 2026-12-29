import { UPLOADS_ORIGIN } from '@/config/env';
import { listR2DirectoryContents, listR2Objects } from '@/lib/cloudflare/r2';

const PREFIX = 'uploads/wallpapers/';

function parseFolder(folder: string) {
  const match = /^(\d+)-([^/]+)$/.exec(folder);
  if (!match || !match[2].trim()) return null;
  const [, id, name] = match;
  const base = `${UPLOADS_ORIGIN}/${PREFIX}${encodeURIComponent(folder)}/`;
  return { id, name, base, preview: base + 'preview.gif' };
}

export async function listWallpapers() {
  if (!UPLOADS_ORIGIN) return [];
  const { directories } = await listR2DirectoryContents(PREFIX);
  return directories.flatMap((directory) => {
    return parseFolder(directory.slice(PREFIX.length, -1)) ?? [];
  });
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
    if (!/\.(skel|atlas|png|json|txt|wav|ogg|gif)$/i.test(file)) continue;
    const versions = folders.get(folder) ?? {};
    versions[file] = `${lastModified.getTime()}-${size}`;
    folders.set(folder, versions);
  }
  return Array.from(folders).flatMap(([folder, versions]) => {
    const character = parseFolder(folder);
    return character && versions['loadJson.json']
      ? [{ ...character, versions }]
      : [];
  });
}

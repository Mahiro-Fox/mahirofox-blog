import { isWallpaperFile } from '@/lib/content/wallpaper-files';
import { readUploadFile } from '@/lib/storage/uploads';

// R2 未放行当前开发域名时，为 WebGL 提供同源二进制资源。
const types: Record<string, string> = {
  skel: 'application/octet-stream',
  atlas: 'text/plain; charset=utf-8',
  json: 'application/json',
  png: 'image/png',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  gif: 'image/gif',
};

export async function GET(request: Request) {
  const key = new URL(request.url).searchParams.get('key') ?? '';
  const file = /^uploads\/wallpapers\/\d+-[^/\\\p{Cc}]+\/(.+)$/u.exec(key)?.[1];
  if (!file || !isWallpaperFile(file)) {
    return new Response(null, { status: 400 });
  }

  try {
    const bytes = await readUploadFile(key);
    if (!bytes.length) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': types[key.slice(key.lastIndexOf('.') + 1)],
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

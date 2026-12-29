import { readUploadFile } from '@/lib/storage/uploads';

// R2 未放行当前开发域名时，为 WebGL 提供同源二进制资源。
const types: Record<string, string> = {
  skel: 'application/octet-stream',
  atlas: 'text/plain; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json',
  png: 'image/png',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  gif: 'image/gif',
};

export async function GET(request: Request) {
  const key = new URL(request.url).searchParams.get('key') ?? '';
  if (
    !/^uploads\/wallpapers\/\d+-[^/\\\p{Cc}]+\/(?:loadJson\.json|preview\.gif|(?:sound\/)?[\w-]+(?:\.wav(?:\.ogg)?|\.ogg)|serifu\.txt|trail\.png|default-bundle\.json|revoltfx-spritesheet\.(?:json|png)|(?:2|4|8)k\/[\w-]+\.(?:skel|atlas|png))$/u.test(
      key
    )
  ) {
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

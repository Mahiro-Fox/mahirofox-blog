/**
 * 给远程资源地址追加 `version=<assetsVersion>` 查询参数。
 *
 * - 兼容 `/uploads/...` 相对路径与绝对 URL；
 * - 已有同名 `version` 参数原位替换，保留其他参数与 hash；
 * - `blob:` / `data:` 等本地地址原样返回，不拼版本。
 */
const LOCAL_SCHEME = /^(?:blob|data):/i;

export function withAssetVersion(
  url: string,
  version: number | string
): string {
  if (!url || LOCAL_SCHEME.test(url)) return url;

  const hashIndex = url.indexOf('#');
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const withoutHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const queryIndex = withoutHash.indexOf('?');
  const base =
    queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const query = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '';

  const parts = query ? query.split('&').filter(Boolean) : [];
  const encoded = `version=${encodeURIComponent(String(version))}`;
  const next: string[] = [];
  let replaced = false;

  for (const part of parts) {
    const rawKey = part.split('=')[0] ?? '';
    let key = rawKey;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    } catch {
      // 非法转义保持原样按字面比较
    }
    if (key === 'version') {
      if (!replaced) {
        next.push(encoded);
        replaced = true;
      }
      continue;
    }
    next.push(part);
  }

  if (!replaced) next.push(encoded);
  return `${base}?${next.join('&')}${hash}`;
}

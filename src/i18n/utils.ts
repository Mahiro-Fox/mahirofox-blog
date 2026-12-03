import { i18nConfig } from './i18n.config';

/** 把 query / hash 从路径里拆出来，避免参与语言前缀判断。 */
function splitHref(href: string): { pathname: string; suffix: string } {
  const index = href.search(/[?#]/);
  if (index === -1) return { pathname: href || '/', suffix: '' };
  return { pathname: href.slice(0, index) || '/', suffix: href.slice(index) };
}

/** 去掉路径上的语言前缀（如 `/cn/admin` → `/admin`）。 */
export function stripLocalePrefix(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  for (const locale of i18nConfig.locales) {
    if (normalized === `/${locale}`) return '/';
    if (normalized.startsWith(`/${locale}/`)) {
      return normalized.slice(locale.length + 1);
    }
  }
  return normalized;
}

/** 按语言生成规范路径：默认语言不带前缀，其余语言带 `/<locale>`。 */
export function localizePath(path: string, locale: string): string {
  const clean = stripLocalePrefix(path);
  if (locale === i18nConfig.defaultLang) return clean;
  return clean === '/' ? `/${locale}` : `/${locale}${clean}`;
}

/**
 * 语言感知的链接生成：
 * - 外链、`//` 协议相对地址、`mailto:`、锚点等非站内绝对路径原样返回；
 * - 站内路径会先剥离已有语言前缀，再按当前语言重新拼接，query / hash 保持不变。
 */
export function localizeHref(href: string, locale: string): string {
  if (!href.startsWith('/') || href.startsWith('//')) return href;
  const { pathname, suffix } = splitHref(href);
  return `${localizePath(pathname, locale)}${suffix}`;
}

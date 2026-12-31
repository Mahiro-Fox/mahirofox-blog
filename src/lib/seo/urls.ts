import { i18nConfig } from '@/i18n/i18n.config';
import {
  isSharedContentPath,
  localizePath,
  stripLocalePrefix,
} from '@/i18n/utils';

/**
 * 在前端 SEO 中，alternates（通常指 <link rel="alternate" ...> 标签）用于告诉搜索引擎当前网页存在其他对应的版本，例如不同语言、不同地区或不同设备（如移动端）的页面。
 * 它能帮助搜索引擎理解这些页面之间的关联，避免将其判定为重复内容，并将正确版本的页面推送给对应的用户。
 */
export function pageAlternates(
  base: string,
  pathname: string,
  lang = i18nConfig.defaultLang
) {
  const path =
    stripLocalePrefix(pathname.split(/[?#]/, 1)[0]).replace(/\/+$/, '') || '/';
  if (/^\/(?:settings|secret|r18-photos)(?:\/|$)|^\/chat\//.test(path)) {
    return {};
  }
  if (isSharedContentPath(path)) return { canonical: base + path };

  const url = (locale: string) => base + localizePath(path, locale);
  return {
    canonical: url(lang),
    languages: {
      en: url('en'),
      'zh-CN': url('cn'),
      'x-default': url(i18nConfig.defaultLang),
    },
  };
}

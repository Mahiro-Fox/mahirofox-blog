import { i18nConfig } from '@/i18n/i18n.config';
import { localizePath, stripLocalePrefix } from '@/i18n/utils';

export function pageUrls(base: string, path: string) {
  const pathname = path.split(/[?#]/, 1)[0].replace(/\/+$/, '') || '/';
  const url = (lang: string) => base + localizePath(pathname, lang);
  return {
    en: url('en'),
    'zh-CN': url('cn'),
    'x-default': url(i18nConfig.defaultLang),
  };
}

export function pageAlternates(base: string, pathname: string, lang: string) {
  const path = stripLocalePrefix(pathname);
  if (/^\/(?:settings|secret|r18-photos)(?:\/|$)|^\/chat\//.test(path)) {
    return {};
  }
  const languages = pageUrls(base, path);
  return {
    canonical: lang === 'cn' ? languages['zh-CN'] : languages.en,
    languages,
  };
}

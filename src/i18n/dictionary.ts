import commonLocale from '../../public/language/common/locale.json';
import { i18nConfig } from './i18n.config';

export type Dictionary = Record<string, string | string[]>;
type LocaleModule = {
  default: Record<string, Dictionary>;
};

const i18nPages: string[] = [
  'header',
  'footer',
  'home',
  'page',
  'photos',
  'videos',
  'moments',
  'guestbook',
  'login',
  'settings',
  'midi',
  'movies',
  'chat',
  'about',
  'audio',
  'audio/ncm',
  'image',
  'image/compressor',
  'image/obfuscator',
  'experience',
  'experience/sonic',
  'experience/aurora',
  'experience/passage',
  'experience/model',
  'experience/avatar-lab',
  'bilibili-parse',
  'r18-photos',
];

// 静态字面量手动映射，方便 bundle 的 tree-shaking
const loaders: Record<string, () => Promise<LocaleModule>> = i18nPages.reduce(
  (acc, key) => {
    acc[key] = () => import(`../../public/language/${key}/locale.json`);
    return acc;
  },
  {} as Record<string, () => Promise<LocaleModule>>
);

function pickLang(localeData: Record<string, Dictionary>, lang: string) {
  return localeData?.[lang] || localeData?.[i18nConfig.defaultLang] || {};
}

/**
 * 仅供服务端组件使用：按当前语言取页面字典（自动合并 common 兜底层）。
 * 客户端组件请使用 useT/useDictionary；非 React 代码请使用 runtime 的 t()。
 */
export const getDictionary = async (
  lang = i18nConfig.defaultLang,
  key = ''
) => {
  if (!i18nConfig.locales.includes(lang)) {
    lang = i18nConfig.defaultLang;
  }

  const common = pickLang(commonLocale, lang);

  if (!key || key === 'common') return common;

  const loader = loaders[key];
  if (!loader) return common;

  const localeModule = await loader();
  const page = pickLang(localeModule.default, lang);

  return { ...common, ...page };
};

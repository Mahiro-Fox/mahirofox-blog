'use client';

import { useParams, useRouter } from 'next/navigation';
import { useCallback, useMemo } from 'react';
import { i18nConfig } from '@/i18n/i18n.config';
import { localizeHref } from '@/i18n/utils';

/**
 * 在 next 的 router 上补充语言感知的导航方法。
 * 调用方只传业务路径（如 `/admin`），会自动按当前 `[lang]` 生成规范 URL，
 * 避免被 proxy 再做一次语言前缀 307。
 */
export function useLocalizedRouter() {
  const router = useRouter();
  const params = useParams<{ lang?: string }>();
  const lang = params?.lang ?? i18nConfig.defaultLang;

  const localize = useCallback(
    (href: string) => localizeHref(href, lang),
    [lang]
  );

  const localizePush = useCallback(
    (href: string) => {
      router.push(localize(href));
    },
    [router, localize]
  );

  const localizeReplace = useCallback(
    (href: string) => {
      router.replace(localize(href));
    },
    [router, localize]
  );

  return useMemo(
    () => ({
      ...router,
      localizeHref: localize,
      localizePush,
      localizeReplace,
    }),
    [router, localize, localizePush, localizeReplace]
  );
}

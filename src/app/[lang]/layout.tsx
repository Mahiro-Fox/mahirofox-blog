import { notFound } from 'next/navigation';
import { i18nConfig } from '@/i18n/i18n.config';

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ lang: string }>;
}) {
  // 带扩展名的路径会跳过 proxy，不能让未知文件名作为语言回退到首页。
  const { lang } = await params;
  if (!i18nConfig.locales.includes(lang)) notFound();
  return children;
}

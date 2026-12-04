import { ReactNode } from 'react';
import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string }>;
}) => {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'audio');
  return {
    title: dict['audio.title'],
    description: dict['audio.description'],
    keywords: dict['audio.keywords'],
  };
};

interface AudioLayoutProps {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}

export default async function AudioLayout({
  children,
  params,
}: AudioLayoutProps) {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'audio');

  return <DictionaryProvider dictionary={dict}>{children}</DictionaryProvider>;
}

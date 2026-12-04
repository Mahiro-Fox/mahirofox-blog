import { ReactNode } from 'react';
import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string }>;
}) => {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'audio/ncm');
  return {
    title: dict['ncm.title'],
    description: dict['ncm.description'],
    keywords: dict['ncm.keywords'],
  };
};

interface NcmToMp3LayoutProps {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}

export default async function NcmToMp3Layout({
  children,
  params,
}: NcmToMp3LayoutProps) {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'audio/ncm');

  return <DictionaryProvider dictionary={dict}>{children}</DictionaryProvider>;
}

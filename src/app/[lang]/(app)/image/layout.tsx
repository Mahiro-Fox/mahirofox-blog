import { ReactNode } from 'react';
import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string }>;
}) => {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'image');
  return {
    title: dict['image.title'],
    description: dict['image.description'],
    keywords: dict['image.keywords'],
  };
};

interface ImageLayoutProps {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}

export default async function ImageLayout({
  children,
  params,
}: ImageLayoutProps) {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'image');

  return <DictionaryProvider dictionary={dict}>{children}</DictionaryProvider>;
}

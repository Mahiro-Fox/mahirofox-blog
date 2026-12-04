import { ReactNode } from 'react';
import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';

export const generateMetadata = async ({
  params,
}: {
  params: Promise<{ lang: string }>;
}) => {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'experience');
  return {
    title: dict['experience.title'],
    description: dict['experience.description'],
    keywords: dict['experience.keywords'],
  };
};

interface ExperienceLayoutProps {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}

export default async function ExperienceLayout({
  children,
  params,
}: ExperienceLayoutProps) {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'experience');

  return <DictionaryProvider dictionary={dict}>{children}</DictionaryProvider>;
}

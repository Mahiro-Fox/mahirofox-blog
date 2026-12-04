import { ReactNode } from 'react';
import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';

interface SettingsLayoutProps {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}

export default async function SettingsLayout({
  children,
  params,
}: SettingsLayoutProps) {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'settings');

  return <DictionaryProvider dictionary={dict}>{children}</DictionaryProvider>;
}

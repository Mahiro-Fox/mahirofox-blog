import { AvatarLab } from '@/app/[lang]/(bare)/experience/avatar-lab/avatar-lab';
import type { Metadata } from 'next';
import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';

/** 调试台不索引；标题/描述走 i18n，随语言切换 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ lang: string }>;
}): Promise<Metadata> {
  const { lang } = await params;
  const dictionary = await getDictionary(lang, 'experience/avatar-lab');
  return {
    title: String(dictionary['avatar-lab.title'] ?? 'Animator Runtime Lab'),
    description: String(dictionary['avatar-lab.subtitle.stack'] ?? ''),
    robots: { index: false, follow: false },
  };
}

export default async function AvatarLabPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const dictionary = await getDictionary(lang, 'experience/avatar-lab');
  return (
    <DictionaryProvider dictionary={dictionary}>
      <AvatarLab />
    </DictionaryProvider>
  );
}

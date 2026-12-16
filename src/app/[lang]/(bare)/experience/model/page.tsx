import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';
import { Model } from './model';

export default async function ModelPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const dictionary = await getDictionary(lang, 'experience/model');
  return (
    <DictionaryProvider dictionary={dictionary}>
      <Model />
    </DictionaryProvider>
  );
}

import { notFound } from 'next/navigation';
import { SpinePlayer } from '@/components/spine/spine-player';
import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';
import { listSpineCharacters } from '@/lib/content/wallpapers';

interface Props {
  params: Promise<{ lang: string; id: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { lang, id } = await params;
  const [dict, items] = await Promise.all([
    getDictionary(lang, 'experience/wallpaper'),
    listSpineCharacters(),
  ]);

  const character = items.find((item) => item.id === id);
  return { title: `${dict['wallpaper.title']}-${character?.name}` };
}

export default async function WallpaperPage({ params }: Props) {
  const { lang, id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const [dictionary, items] = await Promise.all([
    getDictionary(lang, 'experience/wallpaper'),
    listSpineCharacters(),
  ]);
  if (!items.length)
    return <p className="m-auto py-24">{dictionary['wallpaper.empty']}</p>;
  const character = items.find((item) => item.id === id);
  if (!character) notFound();
  return (
    <DictionaryProvider dictionary={dictionary}>
      <SpinePlayer
        lang={lang}
        characters={items}
        initialCharacter={character}
      />
    </DictionaryProvider>
  );
}

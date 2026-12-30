import { notFound } from 'next/navigation';
import { cache } from 'react';
import { SpinePlayer } from '@/components/spine/spine-player';
import { getDictionary } from '@/i18n/dictionary';
import { DictionaryProvider } from '@/i18n/dictionary-provider';
import { listSpineCharacters } from '@/lib/content/wallpapers';

interface Props {
  params: Promise<{ lang: string; id: string }>;
}

// 标题和页面在同一请求内共用 R2 清单，下一次访问仍会读取最新版本。
const getWallpaper = cache(async (lang: string, id: string) => {
  if (!/^\d+$/.test(id)) notFound();
  const [dictionary, items] = await Promise.all([
    getDictionary(lang, 'experience/wallpaper'),
    listSpineCharacters(),
  ]);

  const character = items.find((item) => item.id === id);
  if (items.length && !character) notFound();
  return { dictionary, items, character };
});

export async function generateMetadata({ params }: Props) {
  const { lang, id } = await params;
  const { dictionary, character } = await getWallpaper(lang, id);
  const title = dictionary['wallpaper.title'];
  return { title: character ? `${title}-${character.name}` : title };
}

export default async function WallpaperPage({ params }: Props) {
  const { lang, id } = await params;
  const { dictionary, items, character } = await getWallpaper(lang, id);
  if (!character)
    return <p className="m-auto py-24">{dictionary['wallpaper.empty']}</p>;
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

import { Maximize2 } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { Badge } from '@/components/shadcn-ui/badge';
import { getDictionary } from '@/i18n/dictionary';
import { localizePath } from '@/i18n/utils';
import { listWallpapers } from '@/lib/content/wallpapers';

interface WallpaperGalleryProps {
  params: Promise<{ lang: string }>;
}

export async function generateMetadata({ params }: WallpaperGalleryProps) {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'experience/wallpaper');
  return {
    title: dict['wallpaper.title'],
    description: dict['wallpaper.description'],
    keywords: dict['wallpaper.keywords'],
  };
}

export default async function WallpaperGallery({
  params,
}: WallpaperGalleryProps) {
  const { lang } = await params;
  const [dict, wallpapers] = await Promise.all([
    getDictionary(lang, 'experience/wallpaper'),
    listWallpapers(),
  ]);
  const experience = localizePath('/experience', lang);

  return (
    <div className="mx-auto w-full max-w-6xl px-5 pt-24 pb-20 sm:px-8 sm:pt-28">
      <h1 className="mt-4 mb-8 flex items-center gap-3 text-3xl font-bold tracking-tight">
        {dict['wallpaper.title']}
        <Badge variant="secondary" className="tabular-nums">
          {wallpapers.length}
        </Badge>
      </h1>
      {wallpapers.length === 0 ? (
        <p className="text-muted-foreground border-t py-16 text-center">
          {dict['wallpaper.empty']}
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-x-5 gap-y-8 min-[480px]:grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {wallpapers.map(({ id, name, preview }) => (
            <li key={id}>
              <Link
                href={`${experience}/wallpaper/${id}`}
                prefetch={false}
                className="group focus-visible:ring-ring block rounded-2xl focus-visible:ring-2 focus-visible:ring-offset-4 focus-visible:outline-none"
              >
                <div className="bg-muted relative aspect-square overflow-hidden rounded-2xl">
                  <Image
                    src={preview}
                    alt=""
                    unoptimized
                    width={150}
                    height={150}
                    className="size-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-105"
                  />
                  <span className="absolute right-2 bottom-2 rounded-full bg-black/55 p-2 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                    <Maximize2 className="size-4" />
                  </span>
                </div>
                <p className="mt-2.5 text-center text-sm font-medium">{name}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

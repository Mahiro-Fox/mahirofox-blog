import { LayoutGrid } from 'lucide-react';
import { Button } from '@/components/shadcn-ui/button';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/shadcn-ui/sheet';
import { useT } from '@/i18n/dictionary-provider';
import { cn } from '@/utils/utils';
import { CharacterPreview, type Character } from './character-preview';

interface CharacterSheetProps {
  characters: Character[];
  current: Character;
  showPreview: boolean;
  onSelect: (character: Character) => void;
}

export function CharacterSheet({
  characters,
  current,
  showPreview,
  onSelect,
}: CharacterSheetProps) {
  const t = useT();
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          aria-label={t('wallpaper.choose')}
          className="h-11 gap-2 rounded-full pr-3 pl-1 hover:bg-white/15 hover:text-white"
        >
          {showPreview && (
            <CharacterPreview
              key={current.base}
              character={current}
              size={36}
              className="rounded-full"
            />
          )}
          <span className="max-w-[27vw] truncate">{current.name}</span>
          <LayoutGrid className="opacity-70" />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-[90vw] sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t('wallpaper.choose')}</SheetTitle>
          <SheetDescription>{t('wallpaper.hint')}</SheetDescription>
        </SheetHeader>
        <div className="grid grid-cols-3 gap-x-3 gap-y-5 overflow-y-auto px-4 pt-1 pb-6">
          {characters.map((item) => (
            <SheetClose key={item.id} asChild>
              <Button
                variant="ghost"
                className="group h-auto flex-col p-0 text-sm whitespace-normal"
                type="button"
                aria-pressed={item.id === current.id}
                onClick={() => onSelect(item)}
              >
                <CharacterPreview
                  character={item}
                  size={150}
                  className={cn(
                    'mb-2 aspect-square w-full rounded-xl object-cover transition-opacity group-hover:opacity-80',
                    item.id === current.id &&
                      'ring-primary ring-2 ring-offset-2'
                  )}
                />
                {item.name}
              </Button>
            </SheetClose>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}

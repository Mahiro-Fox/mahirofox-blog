import { Eye, EyeOff, MousePointer2, SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/shadcn-ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/shadcn-ui/sheet';
import { Slider } from '@/components/shadcn-ui/slider';
import { Toggle } from '@/components/shadcn-ui/toggle';
import { useT } from '@/i18n/dictionary-provider';
import {
  qualities as allQualities,
  type Quality,
} from '@/lib/content/wallpaper-files';
import type { Preferences } from './scene';

const ranges = [
  ['musicVolume', 0, 1],
  ['volume', 0, 1],
  ['trackingStrength', 0.5, 5],
  ['zoom', 0.5, 2],
  ['offsetX', -0.7, 0.7],
  ['offsetY', -0.7, 0.7],
] as const;

interface SettingsProps {
  className: string;
  options: Preferences;
  quality: Quality;
  qualities: Quality[];
  update: (patch: Partial<Preferences>) => void;
  setQuality: (quality: Quality) => void;
  reset: () => void;
}

export function PlayerSettings({
  className,
  options,
  quality,
  qualities,
  update,
  setQuality,
  reset,
}: SettingsProps) {
  const t = useT();
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          className={className}
          size="icon-lg"
          aria-label={t('wallpaper.settings')}
        >
          <SlidersHorizontal />
        </Button>
      </SheetTrigger>
      <SheetContent
        className="overflow-y-auto sm:max-w-sm"
        overlayClassName="bg-black/20"
      >
        <SheetHeader>
          <SheetTitle>{t('wallpaper.settings')}</SheetTitle>
          <SheetDescription>{t('wallpaper.hint')}</SheetDescription>
        </SheetHeader>
        <div className="space-y-7 px-5 pb-8">
          <div>
            <p className="mb-3 text-sm font-medium">{t('wallpaper.quality')}</p>
            <div className="flex gap-2">
              {allQualities.map((q) => (
                <Button
                  key={q}
                  disabled={!qualities.includes(q)}
                  className="flex-1"
                  variant={quality === q ? 'default' : 'outline'}
                  aria-pressed={quality === q}
                  onClick={() => {
                    setQuality(q);
                    update({ paused: false });
                  }}
                >
                  {q.toUpperCase()}
                </Button>
              ))}
            </div>
          </div>
          {ranges.map(([key, min, max]) => (
            <div key={key}>
              <div className="mb-4 flex justify-between text-sm">
                <span id={key}>{t('wallpaper.' + key)}</span>
                <span className="text-muted-foreground tabular-nums">
                  {Math.round(options[key] * 100)}%
                </span>
              </div>
              <Slider
                aria-labelledby={key}
                disabled={key === 'trackingStrength' && !options.tracking}
                value={[options[key]]}
                min={min}
                max={max}
                step={0.01}
                onValueChange={([v]) => update({ [key]: v })}
              />
            </div>
          ))}
          <div className="grid grid-cols-2 gap-2">
            <Toggle
              variant="outline"
              pressed={options.tracking}
              onPressedChange={(tracking) => update({ tracking })}
              className="w-full"
            >
              {options.tracking ? <Eye /> : <EyeOff />}
              {t('wallpaper.tracking')}
            </Toggle>
            <Toggle
              variant="outline"
              pressed={options.trail}
              onPressedChange={(trail) => update({ trail })}
              className="w-full"
            >
              <MousePointer2 />
              {t('wallpaper.trail')}
            </Toggle>
          </div>
          <Button variant="secondary" className="w-full" onClick={reset}>
            {t('wallpaper.reset')}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

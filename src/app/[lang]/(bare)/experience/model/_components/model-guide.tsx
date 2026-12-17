'use client';

import { CircleHelp } from 'lucide-react';
import { Button } from '@/components/shadcn-ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/shadcn-ui/dialog';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/shadcn-ui/tabs';
import { useT } from '@/i18n/dictionary-provider';

const sections = [
  { id: 'basic', paragraphs: ['view', 'wheel', 'gesture'] },
  { id: 'unity', paragraphs: ['layers', 'params', 'clip'] },
];

export function ModelGuide({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="bg-background/85 dark:bg-background/85 rounded-full text-xs shadow-sm backdrop-blur-[2px]"
        >
          <CircleHelp aria-hidden />
          {t('model.guide.open')}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="pr-6">
          <DialogTitle>{t('model.guide.title')}</DialogTitle>
          <DialogDescription className="leading-relaxed">
            {t('model.guide.description')}
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="basic" className="gap-4">
          <TabsList className="w-full" aria-label={t('model.guide.open')}>
            {sections.map(({ id }) => (
              <TabsTrigger key={id} value={id}>
                {t(`model.guide.${id}`)}
              </TabsTrigger>
            ))}
          </TabsList>
          {sections.map(({ id, paragraphs }) => (
            <TabsContent
              key={id}
              value={id}
              className="space-y-3 text-sm leading-6"
            >
              {paragraphs.map((key) => (
                <p key={key}>{t(`model.guide.${id}.${key}`)}</p>
              ))}
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

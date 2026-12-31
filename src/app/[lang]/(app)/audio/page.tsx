import { ArrowRight, FileMusic } from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/shadcn-ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shadcn-ui/card';
import { getDictionary } from '@/i18n/dictionary';
import { localizePath } from '@/i18n/utils';

const audioTools = [
  {
    href: '/audio/ncm',
    icon: FileMusic,
    titleKey: 'audio.ncm_title',
    descriptionKey: 'audio.ncm_description',
    tagKey: 'audio.ncm_tag',
  },
];

export default async function AudioPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const dict = await getDictionary(lang, 'audio');

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="space-y-3">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight">
            {dict['audio.title']}
          </h1>
          <Badge variant="outline">{dict['audio.local_badge']}</Badge>
        </div>
        <p className="text-muted-foreground max-w-2xl text-sm">
          {dict['audio.subtitle']}
        </p>
      </header>

      <section className="mt-8 space-y-4">
        <h2 className="text-muted-foreground text-sm font-medium">
          {dict['audio.tools_title']}
        </h2>

        <div className="grid gap-4 sm:grid-cols-2">
          {audioTools.map((tool) => {
            const Icon = tool.icon;
            return (
              <Link
                key={tool.href}
                href={localizePath(tool.href, lang)}
                className="group focus-visible:ring-ring rounded-xl focus-visible:ring-2 focus-visible:outline-none"
              >
                <Card className="group-hover:border-primary/60 h-full transition-colors">
                  <CardHeader>
                    <div className="flex items-start justify-between gap-3">
                      <div className="bg-primary/10 text-primary flex h-11 w-11 items-center justify-center rounded-lg">
                        <Icon className="h-5 w-5" />
                      </div>
                      <Badge variant="secondary">{dict[tool.tagKey]}</Badge>
                    </div>
                    <CardTitle className="mt-2 text-base">
                      {dict[tool.titleKey]}
                    </CardTitle>
                    <CardDescription>
                      {dict[tool.descriptionKey]}
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <span className="text-primary inline-flex items-center gap-1 text-sm font-medium">
                      {dict['audio.open']}
                      <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                    </span>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}

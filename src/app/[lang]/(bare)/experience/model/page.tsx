import { ModelExperience } from '@/app/[lang]/(bare)/experience/model/model-experience';
import { VIEWER_MODELS } from '@/app/[lang]/(bare)/experience/model/models';
import { getDictionary } from '@/i18n/dictionary';

export default async function ModelViewerPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const dictionary = await getDictionary(lang, 'experience/model');
  const text = (key: string) => String(dictionary[key] ?? '');

  return (
    <ModelExperience
      models={VIEWER_MODELS}
      title={text('model.title')}
      subtitle={text('model.subtitle')}
      hint={text('model.hint')}
      labels={{
        loading: text('model.loading'),
        autoRotate: text('model.controls.auto_rotate'),
        grid: text('model.controls.grid'),
        reset: text('model.controls.reset'),
        webglUnsupported: text('model.webgl_unsupported'),
        webglHint: text('model.webgl_hint'),
      }}
    />
  );
}

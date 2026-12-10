import { getPublicViewerModels } from '@/actions/admin/viewer-model-actions';
import { ModelExperience } from '@/app/[lang]/(bare)/experience/model/model-experience';
import { VIEWER_MODELS } from '@/app/[lang]/(bare)/experience/model/models';
import { getDictionary } from '@/i18n/dictionary';

export default async function ModelViewerPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const [dictionary, fetchedModels] = await Promise.all([
    getDictionary(lang, 'experience/model'),
    getPublicViewerModels(),
  ]);
  const text = (key: string) => String(dictionary[key] ?? '');
  // 接口失败或表为空时回退到常量，保证预览器始终有内容
  const models = fetchedModels?.length ? fetchedModels : VIEWER_MODELS;

  return (
    <ModelExperience
      models={models}
      title={text('model.title')}
      subtitle={text('model.subtitle')}
      hint={text('model.hint')}
      labels={{
        mobileHint: text('model.mobile_hint'),
        loading: text('model.loading'),
        autoRotate: text('model.controls.auto_rotate'),
        grid: text('model.controls.grid'),
        reset: text('model.controls.reset'),
        interact: text('model.controls.interact'),
        webglUnsupported: text('model.webgl_unsupported'),
        webglHint: text('model.webgl_hint'),
        expression: {
          open: text('model.expression.open'),
          title: text('model.expression.title'),
          description: text('model.expression.description'),
          presets: text('model.expression.presets'),
          presetsLoading: text('model.expression.presets_loading'),
          clear: text('model.expression.clear'),
          empty: text('model.expression.empty'),
          sections: {
            EYE: text('model.expression.sections.eye'),
            EYELID: text('model.expression.sections.eyelid'),
            EYELASH: text('model.expression.sections.eyelash'),
            EYEBROW: text('model.expression.sections.eyebrow'),
            HIGHLIGHT: text('model.expression.sections.highlight'),
            EYE_PUPIL: text('model.expression.sections.pupil'),
            EYE_OPTION: text('model.expression.sections.eye_option'),
            MOUTH: text('model.expression.sections.mouth'),
            TOOTH: text('model.expression.sections.tooth'),
            TONGUE: text('model.expression.sections.tongue'),
            'FACE CUSTOM': text('model.expression.sections.face'),
            EXTRA: text('model.expression.sections.extra'),
            MMD: text('model.expression.sections.mmd'),
          },
        },
        parts: {
          open: text('model.parts.open'),
          title: text('model.parts.title'),
          description: text('model.parts.description'),
          showAll: text('model.parts.show_all'),
          empty: text('model.parts.empty'),
        },
      }}
    />
  );
}

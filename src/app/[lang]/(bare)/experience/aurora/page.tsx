import { AuroraExperience } from '@/app/[lang]/(bare)/experience/aurora/aurora-experience';
import {
  AURORA_PRESET_IDS,
  type AuroraPresetId,
} from '@/app/[lang]/(bare)/experience/aurora/presets';
import { getDictionary } from '@/i18n/dictionary';

export default async function AuroraPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const dictionary = await getDictionary(lang, 'experience/aurora');
  const text = (key: string) => String(dictionary[key] ?? '');

  const presets = AURORA_PRESET_IDS.reduce(
    (acc, id) => {
      acc[id] = text(`aurora.controls.presets.${id}`);
      return acc;
    },
    {} as Record<AuroraPresetId, string>
  );

  return (
    <AuroraExperience
      title={text('aurora.title')}
      subtitle={text('aurora.subtitle')}
      hint={text('aurora.hint')}
      labels={{
        open: text('aurora.controls.open'),
        title: text('aurora.controls.title'),
        description: text('aurora.controls.description'),
        preset: text('aurora.controls.preset'),
        presetHint: text('aurora.controls.preset_hint'),
        appearance: text('aurora.controls.appearance'),
        parameters: text('aurora.controls.parameters'),
        performance: text('aurora.controls.performance'),
        presets,
        hueX: text('aurora.controls.hue_x'),
        hueY: text('aurora.controls.hue_y'),
        hueZ: text('aurora.controls.hue_z'),
        brightness: text('aurora.controls.brightness'),
        speed: text('aurora.controls.speed'),
        steps: text('aurora.controls.steps'),
        iterations: text('aurora.controls.iterations'),
        hueFlow: text('aurora.controls.hue_flow'),
        autoDrift: text('aurora.controls.auto_drift'),
        paused: text('aurora.controls.paused'),
        highResolution: text('aurora.controls.high_resolution'),
        highFrameRate: text('aurora.controls.high_frame_rate'),
        reset: text('aurora.controls.reset'),
      }}
    />
  );
}

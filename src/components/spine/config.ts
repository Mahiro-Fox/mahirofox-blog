import { z } from 'zod';

const fileName = z.string().regex(/^[\w-]+$/);
const legacySchema = z.object({
  fileNames: z.array(fileName).nonempty(),
  animationIndex: z.array(
    z.object({ name: fileName, animationName: z.string() })
  ),
  indexs: z.array(z.number()).default([]),
  touchbone: z.string().default('Touch_Eye'),
  eyeRadius: z.number().positive().default(17),
  headAnimation: z.string().default('Pat_01'),
  headAnimationEnd: z.string().default('PatEnd_01'),
  bgString: z.string().optional(),
  talkMax: z.number().int().positive().default(5),
  language: z.array(z.string()).default([]),
  particle: z
    .object({
      particleName: z.string(),
      autoPlay: z.boolean(),
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .optional(),
});

const interaction = z.object({
  BoneName: z.string(),
  Width: z.number().positive(),
  Height: z.number().positive(),
  Animations: z.array(z.string()).nonempty(),
  AnimationIndex: z.number().int().min(1).max(100),
  TextIndex: z.number().int().nonnegative().default(0),
  ClickType: z.enum(['click', 'pointerdown']),
  EmptyAnimation: z.boolean().default(true),
});

const v5Schema = z.object({
  SettingModel: z.object({
    version: z.literal(5),
    skel: z.string().regex(/^[\w-]+\.skel$/),
    atlas: z.string().regex(/^[\w-]+\.atlas$/),
    eyeTouch: z.string().default('Touch_Me'),
    idol: z.string(),
    startAnimation: z.string().optional(),
    startScene: z.boolean().default(true),
    angle: z.number().default(0),
    x: z.number(),
    y: z.number(),
    scale: z.number().positive(),
  }),
  EventInfos: z.array(interaction).default([]),
  AnimationsTexts: z
    .record(z.string(), z.record(z.string(), z.string()))
    .default({}),
});

export type Interaction = z.infer<typeof interaction>;
export type ParticleConfig = z.infer<typeof legacySchema>['particle'];
export interface ModelSource {
  skel: string;
  atlas: string;
  intro?: string;
  zIndex: number;
}

export function parseConfig(raw: unknown) {
  if (raw && typeof raw === 'object' && 'SettingModel' in raw) {
    const {
      SettingModel: m,
      EventInfos,
      AnimationsTexts,
    } = v5Schema.parse(raw);
    return {
      models: [
        {
          skel: m.skel,
          atlas: m.atlas,
          intro: m.startScene ? m.startAnimation : undefined,
          zIndex: 0,
        },
      ],
      idle: m.idol,
      touchbone: m.eyeTouch,
      eyeRadius: 17,
      bgString: undefined,
      particle: undefined,
      v5: { settings: m, events: EventInfos, subtitles: AnimationsTexts },
      legacy: undefined,
    };
  }
  const legacy = legacySchema.parse(raw);
  return {
    models: legacy.fileNames.map((name, i) => ({
      skel: name + '.skel',
      atlas: name + '.atlas',
      intro: legacy.animationIndex.find((item) => item.name === name)
        ?.animationName,
      zIndex: legacy.indexs[i] ?? -i,
    })),
    idle: 'Idle_01',
    touchbone: legacy.touchbone,
    eyeRadius: legacy.eyeRadius,
    bgString: legacy.bgString,
    particle: legacy.particle,
    legacy,
    v5: undefined,
  };
}

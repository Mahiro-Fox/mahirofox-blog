import { z } from 'zod';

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

// 自有格式保留骨骼事件原名，资源路径仅允许指向角色目录中的固定子目录。
export const wallpaperSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(/^\d+$/),
  name: z.string().min(1),
  runtime: z.enum(['3.8', '4.1', '4.2']),
  models: z
    .array(
      z.object({
        skel: z.string().regex(/^[\w-]+\.skel$/),
        atlas: z.string().regex(/^[\w-]+\.atlas$/),

        intro: z.string().optional(),
        zIndex: z.number(),
      })
    )
    .nonempty(),
  idle: z.string(),
  background: z.string().optional(),
  layout: z
    .object({
      angle: z.number().default(0),
      x: z.number(),
      y: z.number(),
      scale: z.number().positive(),
    })
    .optional(),
  tracking: z.object({ bone: z.string(), radius: z.number().positive() }),
  interactions: z.array(interaction),
  gestures: z
    .object({
      headAnimation: z.string().default('Pat_01'),
      headAnimationEnd: z.string().default('PatEnd_01'),
      talkMax: z.number().int().positive().default(5),
    })
    .optional(),
  audio: z.object({
    bgm: z
      .string()
      .regex(/^audio\/bgm\.(wav|ogg|mp3)$/)
      .optional(),
    voices: z.record(
      z.string(),
      z.string().regex(/^audio\/voices\/[\w-]+\.(wav|ogg|mp3)$/)
    ),
  }),
  subtitles: z.array(z.string().regex(/^[a-z]{2}$/)),
  effects: z.object({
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
  }),
});

export type Wallpaper = z.infer<typeof wallpaperSchema>;

export type ModelSource = Wallpaper['models'][number];
export type Interaction = Wallpaper['interactions'][number];
export type ParticleConfig = Wallpaper['effects']['particle'];

import {
  BLEND_MODES,
  Container,
  Point,
  SimpleRope,
  Spritesheet,
  Texture,
} from 'pixi.js';
import { FX } from 'revolt-fx';
import type { ParticleConfig } from '@/lib/content/wallpaper-schema';
import type { sceneAssets } from './assets';

type Assets = ReturnType<typeof sceneAssets>['effects'];
const historySize = 20;
const trailSize = 100;

// 同原版 SimpleRope，按相邻点的中心差分做三次 Hermite 插值。
function sample(values: number[], position: number) {
  const i = Math.floor(position);
  const t = position - i;
  const a = values[Math.max(0, i - 1)];
  const b = values[i];
  const c = values[Math.min(i + 1, historySize - 1)];
  const d = values[Math.min(i + 2, historySize - 1)];
  return (
    b +
    0.5 *
      t *
      (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
  );
}

function createTrail(texture: Texture, layer: Container) {
  const points = Array.from({ length: trailSize }, () => new Point());
  const rope = new SimpleRope(texture, points);
  rope.blendMode = BLEND_MODES.ADD;
  rope.visible = false;
  layer.addChild(rope);
  const xs: number[] = [];
  const ys: number[] = [];
  const pointer = new Point();
  let remaining = 0;
  return {
    move(x: number, y: number) {
      if (!remaining) {
        for (let i = 0; i < historySize; i++) {
          xs[i] = x;
          ys[i] = y;
        }
      }
      pointer.set(x, y);
      remaining = historySize;
    },
    update() {
      if (!remaining) {
        rope.visible = false;
        return;
      }
      remaining--;
      xs.pop();
      xs.unshift(pointer.x);
      ys.pop();
      ys.unshift(pointer.y);
      for (let i = 0; i < points.length; i++) {
        const pos = (i / points.length) * historySize;
        points[i].set(sample(xs, pos), sample(ys, pos));
      }
      rope.visible = remaining > 0;
    },
  };
}

async function createParticles(
  assets: Assets,
  config: ParticleConfig,
  layer: Container,
  signal: AbortSignal
) {
  const [bundle, data, texture] = await Promise.all([
    assets.read('default-bundle.json').then((r) => r.json()),
    assets.read('revoltfx-spritesheet.json').then((r) => r.json()),
    assets.loadTexture('revoltfx-spritesheet.png'),
  ]);
  signal.throwIfAborted();
  const sheet = new Spritesheet(texture, data);
  const fx = new FX();
  try {
    await sheet.parse();
    signal.throwIfAborted();
    const parsed = fx.initBundle(bundle);
    // Pixi 7 的手动图集解析只填充 TextureCache。
    if (!parsed.sprites.length)
      fx.parseSpriteSheet(sheet, bundle.spritesheetFilter);
    const ambient = config
      ? fx.getParticleEmitter(config.particleName, false)
      : null;
    ambient?.init(layer, config?.autoPlay);
    return {
      resize(width: number, height: number) {
        if (!ambient || !config) return;
        const params = ambient.settings?.core.params;
        if (params && 'width' in params) {
          params.width = width * config.width;
          params.height = height * config.height;
        }
        ambient.x = width * config.x;
        ambient.y = height * config.y;
      },
      burst(x: number, y: number) {
        const emitter = fx.getParticleEmitter('plasma-shield-hit');
        emitter.init(layer, false);
        emitter.x = x;
        emitter.y = y;
        emitter.start();
      },
      update: () => fx.update(),
      resume: () => fx.start(),
      destroy() {
        fx.dispose();
        sheet.destroy(false);
      },
    };
  } catch (error) {
    fx.dispose();
    sheet.destroy(false);
    throw error;
  }
}

export function createEffects(
  stage: Container,
  assets: Assets,
  config: ParticleConfig,
  signal: AbortSignal
) {
  const layer = new Container();
  const particles = new Container();
  layer.addChild(particles);
  stage.addChild(layer);
  let trail: ReturnType<typeof createTrail> | undefined;
  let effects: Awaited<ReturnType<typeof createParticles>> | undefined;
  let width = 0,
    height = 0;
  // 特效单独加载，缺少可选资源时主场景仍可播放。
  function warn(error: unknown) {
    if (!signal.aborted) console.warn('壁纸特效加载失败', error);
  }
  let fallback: Texture | undefined;
  if (!assets.has('trail.png')) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 16;
    const ctx = canvas.getContext('2d')!;
    const glow = ctx.createLinearGradient(0, 0, 0, 16);
    glow.addColorStop(0, 'transparent');
    glow.addColorStop(0.5, '#a5e4ff');
    glow.addColorStop(1, 'transparent');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 128, 16);
    ctx.globalCompositeOperation = 'destination-in';
    const fade = ctx.createLinearGradient(0, 0, 128, 0);
    fade.addColorStop(0, 'white');
    fade.addColorStop(1, 'transparent');
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, 128, 16);
    fallback = Texture.from(canvas);
    trail = createTrail(fallback, layer);
  } else
    assets
      .loadTexture('trail.png')
      .then((texture) => {
        if (!signal.aborted) trail = createTrail(new Texture(texture), layer);
      })
      .catch(warn);
  if (
    [
      'default-bundle.json',
      'revoltfx-spritesheet.json',
      'revoltfx-spritesheet.png',
    ].every(assets.has)
  )
    createParticles(assets, config, particles, signal)
      .then((result) => {
        if (signal.aborted) {
          result.destroy();
          return;
        }
        effects = result;
        effects.resize(width, height);
      })
      .catch(warn);
  return {
    resize(w: number, h: number) {
      width = w;
      height = h;
      effects?.resize(w, h);
    },
    move(x: number, y: number) {
      trail?.move(x, y);
    },
    burst(x: number, y: number) {
      effects?.burst(x, y);
    },
    update() {
      effects?.update();
      trail?.update();
    },
    resume() {
      effects?.resume();
    },
    destroy() {
      effects?.destroy();
      fallback?.destroy(true);
    },
  };
}

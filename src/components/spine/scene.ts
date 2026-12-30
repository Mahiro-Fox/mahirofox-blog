import { Application, Container, Point } from 'pixi.js';
import type { Quality } from '@/lib/content/wallpaper-files';
import { animationPair } from './animation';
import { sceneAssets } from './assets';
import type { SpineSource } from './cache';
import { createEffects } from './effects';
import { createInteractions } from './interaction';
import { createLoadProgress, type ReportSpineLoad } from './loading';
import type { Model } from './runtime';
import { createSound } from './sound';
import { preloadVoices } from './voice-preload';

export interface Preferences {
  zoom: number;
  offsetX: number;
  offsetY: number;
  tracking: boolean;
  trail: boolean;
  trackingStrength: number;
  musicVolume: number;
  volume: number;
  paused: boolean;
}

interface Options {
  host: HTMLDivElement;
  source: SpineSource;
  refresh: boolean;
  lang: string;
  quality: Quality;
  signal: AbortSignal;
  preferences: () => Preferences;
  caption: (line: string) => void;
  onIdle: () => void;
  report: ReportSpineLoad;
}

export async function mountScene({
  host,
  source,
  refresh,
  lang,
  signal,
  quality,
  preferences,
  caption,
  onIdle,
  report,
}: Options) {
  signal.throwIfAborted();
  const progress = createLoadProgress(source.versions, quality, signal, report);
  const assets = sceneAssets(source, signal, refresh, progress);
  const config = await assets.config();
  const {
    gestures,
    idle,
    layout,
    interactions: zones,
    subtitles,
    audio,
  } = config;
  signal.throwIfAborted();
  const app = new Application<HTMLCanvasElement>({
    autoStart: false,
    antialias: true,
    autoDensity: true,
    resolution: Math.min(window.devicePixelRatio, 2),
    backgroundAlpha: 0,
  });
  const canvas = app.view;
  const world = new Container();
  app.stage.addChild(world);
  const effects = createEffects(
    app.stage,
    assets.effects,
    config.effects.particle,
    signal
  );
  const observer = new ResizeObserver(() => resize());
  let hold: number | undefined;
  signal.addEventListener(
    'abort',
    () => {
      observer.disconnect();
      window.clearTimeout(hold);
      effects.destroy();
      app.destroy(true, { children: true });
      assets.dispose();
    },
    { once: true }
  );

  progress.read();
  const voices = preloadVoices(
    Object.keys(source.versions),
    assets.audio,
    signal
  );
  const subtitleLang = subtitles.includes(lang)
    ? lang
    : subtitles.includes('cn')
      ? 'cn'
      : subtitles[0];
  const [models, translated] = await Promise.all([
    Promise.all(
      config.models.map(async (layer) => {
        const model = await assets.loadModel(layer, quality);
        if (signal.aborted) {
          model.destroy({ children: true });
          signal.throwIfAborted();
        }
        // 单层就绪后立即交给场景持有，其他层失败或取消时也会统一释放。
        model.autoUpdate = false;
        model.zIndex = layer.zIndex;
        world.addChild(model);
        return model;
      })
    ),
    subtitleLang
      ? assets.lines(subtitleLang).catch(() => undefined)
      : undefined,
  ]);
  progress.waitForVoice();
  await voices;
  progress.finish();
  signal.throwIfAborted();
  const sound = createSound(assets.audio, signal, audio.bgm);
  const main = models[0];
  const eye = main.skeleton.findBone(config.tracking.bone);
  const interactions = zones.length
    ? createInteractions(main, zones)
    : undefined;
  const lines = new Map(
    Object.entries(translated ?? {}).map(([name, line]) => [
      name,
      line.replace(/<br\s*\/?>/gi, '\n'),
    ])
  );
  const pointer = new Point();
  let looking = false;
  let patting = false;
  let pressed: number | null = null;
  let nextLine = 1;
  let busy = false;
  let paused = false;
  let ready = false;
  let focusX = 0;
  world.sortableChildren = true;

  function resize() {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    if (app.screen.width !== w || app.screen.height !== h)
      app.renderer.resize(w, h);
    const { zoom, offsetX, offsetY } = preferences();
    effects.resize(w, h);
    if (layout) {
      // 按原始构图等比铺满屏幕，保留作者设置的中心偏移。
      const m = layout;
      const height = m.y > 1200 ? 1440 : 1080;
      const fit = Math.max(w / ((height * 16) / 9), h / height) * zoom;
      world.scale.set(fit * m.scale);
      world.angle = m.angle;
      world.position.set(
        w * (0.5 + offsetX) + (m.x - (height * 8) / 9) * fit,
        h * (0.5 + offsetY) + (m.y - height / 2) * fit
      );
      if (paused) app.render();
      return;
    }
    // 场景的外缘可能透明，按中心安全区域取景，竖屏时以待机眼位为中心。
    const scale = Math.max(w / 3100, h / 2000) * zoom;
    const focus = w / h < 1 ? focusX * scale : 0;
    world.scale.set(scale);
    world.position.set(
      w * (0.5 + offsetX) - focus,
      h * (0.5 + offsetY) + 1080 * scale
    );
    if (paused) app.render();
  }

  function start(model: Model, index: number, skip = false) {
    const { intro } = config.models[index];
    const has = (key: string) =>
      model.skeleton.data.animations.some((item) => item.name === key);
    const state = model.state;
    state.clearTracks();
    model.skeleton.setToSetupPose();
    state.data.defaultMix = 0.25;
    if (layout) {
      state.setAnimation(0, idle, true);
      if (!skip && intro && has(intro)) {
        state.setAnimation(1, intro, false);
        state.addEmptyAnimation(1, 1, 0);
      }
    } else if (intro && has(intro) && !(skip && has(idle))) {
      state.setAnimation(0, intro, !has(idle));
      if (has(idle)) state.addAnimation(0, idle, true, 0);
    } else if (has(idle)) state.setAnimation(0, idle, true);
    if (config.background && has(config.background))
      state.setAnimation(10, config.background, true);
    model.update(0);
  }

  if (!layout && eye) {
    start(main, 0, true);
    focusX = eye.worldX;
  }
  function intro(skip: boolean) {
    interactions?.reset();
    pressed = null;
    ready = false;
    busy = false;
    patting = false;
    window.clearTimeout(hold);
    sound.stopVoice();
    caption('');
    models.forEach((model, index) => start(model, index, skip));
    resize();
  }
  const animations = new Set(
    main.skeleton.data.animations.map((item) => item.name)
  );
  const state = main.state;
  // A 和 M 分别叠加到独立轨道，保留底层待机动画。
  function overlay(prefix: string, track: number, release = true) {
    let count = 0;
    animationPair(prefix).forEach((name, i) => {
      if (!animations.has(name)) return;
      const entry = state.setAnimation(track + i, name, false);
      entry.mixDuration = 0.25;
      if (release) state.addEmptyAnimation(track + i, 0.35, 0);
      count++;
    });
    return count > 0;
  }
  function talk() {
    if (!ready || busy || patting || preferences().paused) return;
    if (interactions) {
      busy = interactions.talk();
      return;
    }
    if (!gestures) return;
    const prefix = 'Talk_' + String(nextLine).padStart(2, '0');
    if (overlay(prefix, 3)) {
      busy = true;
      nextLine = (nextLine % gestures.talkMax) + 1;
    }
  }

  // 部分骨骼在两个配对轨道上同时发送同一个语音事件。
  const frameEvents = new Set<string>();
  state.addListener({
    event: (_entry: unknown, event: { data: { name: string } }) => {
      const name = event.data.name;
      if (frameEvents.has(name)) return;
      const file = audio.voices[name];
      if (!file && !lines.has(name)) return;
      frameEvents.add(name);
      caption(lines.get(name) ?? '');
      if (file && assets.has(file)) sound.speak(file);
    },
  });

  function move(event: PointerEvent) {
    pointer.set(event.offsetX, event.offsetY);
    if (!paused && preferences().trail) effects.move(pointer.x, pointer.y);
    looking = true;
  }
  function down(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || preferences().paused) return;
    move(event);
    effects.burst(pointer.x, pointer.y);
    canvas.setPointerCapture(event.pointerId);
    pressed = event.pointerId;
    if (!ready || busy) return;
    if (interactions) {
      patting = interactions.hit('pointerdown', main.toLocal(pointer));
      busy = patting;
      return;
    }
    if (!eye || !gestures) return;
    const local = main.toLocal(pointer);
    if (Math.hypot(local.x - eye.worldX, local.y - eye.worldY) > 400) return;
    hold = window.setTimeout(() => {
      if (!preferences().paused)
        patting = overlay(gestures.headAnimation, 5, false);
    }, 100);
  }
  function release(event: PointerEvent) {
    if (pressed !== event.pointerId) return;
    window.clearTimeout(hold);
    pressed = null;
    if (interactions) {
      interactions.release();
      if (!patting && ready && !busy && !paused && event.type === 'pointerup') {
        busy = interactions.hit(
          'click',
          main.toLocal(new Point(event.offsetX, event.offsetY))
        );
      }
      patting = false;
    } else if (patting && gestures) {
      if (!overlay(gestures.headAnimationEnd, 5)) {
        state.setEmptyAnimation(5, 0.3);
        state.setEmptyAnimation(6, 0.3);
      }
      patting = false;
    } else if (event.type === 'pointerup') talk();
    if (event.pointerType !== 'mouse') looking = false;
  }
  canvas.addEventListener('pointerdown', down, { signal });
  canvas.addEventListener('pointerup', release, { signal });
  canvas.addEventListener('pointercancel', release, { signal });
  canvas.addEventListener('pointermove', move, { signal });
  canvas.addEventListener(
    'pointerleave',
    () => {
      looking = false;
    },
    { signal }
  );

  const gaze = new Point();
  const origin = new Point(
    layout && eye ? eye.data.x : 0,
    layout && eye ? eye.data.y : 0
  );
  function updateEyes(dt: number) {
    if (!eye?.parent) return;
    const target =
      looking && (preferences().tracking || patting)
        ? eye.parent.worldToLocal(main.toLocal(pointer))
        : origin;
    const x = target.x - origin.x;
    const y = target.y - origin.y;
    // 在骨骼局部坐标系内扩大眼球活动半径，避免分辨率和画面缩放改变幅度。
    const radius = config.tracking.radius * preferences().trackingStrength;
    const weight = Math.min(1, radius / (Math.hypot(x, y) || 1));
    const smooth = 1 - Math.exp(-14 * dt);
    gaze.x += (x * weight - gaze.x) * smooth;
    gaze.y += (y * weight - gaze.y) * smooth;
    eye.x = origin.x + gaze.x;
    eye.y = origin.y + gaze.y;
  }

  // 暂停时停掉 Pixi 渲染循环，调整缩放和构图时只重绘一帧。
  function syncPreferences() {
    const options = preferences();
    sound.sync(options.musicVolume, options.volume, options.paused);
    if (paused !== options.paused) {
      paused = options.paused;
      if (paused) {
        app.stop();
      } else {
        app.start();
        effects.resume();
      }
    }
    resize();
  }

  const useEyeHook = 'beforeUpdateWorldTransforms' in main;
  if (useEyeHook) {
    main.beforeUpdateWorldTransforms = () => {
      if (ready) updateEyes(Math.min(app.ticker.deltaMS / 1000, 0.1));
    };
  }
  host.appendChild(canvas);
  observer.observe(host);
  app.ticker.add(() => {
    const dt = Math.min(app.ticker.deltaMS / 1000, 0.1);
    frameEvents.clear();
    if (ready && !useEyeHook) updateEyes(dt);
    for (const model of models) model.update(dt);
    effects.update();
    if (
      !ready &&
      (layout
        ? !state.tracks[1]
        : state.tracks[0]?.animation?.name === idle || !animations.has(idle))
    ) {
      ready = true;
      // 梓、星野等角色的入场轨道也会发出台词事件，不经过互动结束逻辑。
      caption('');
      onIdle();
      resize();
    }
    if (
      busy &&
      (interactions
        ? interactions.finished()
        : ![3, 4].some((i) => state.tracks[i]))
    ) {
      busy = false;
      caption('');
    }
  });
  app.start();
  syncPreferences();
  // 先绑定事件并同步音量，再求首帧，避免遗漏时间为 0 的入场语音。
  models.forEach((model, index) => start(model, index));
  if (paused) app.render();
  return { talk, intro, syncPreferences };
}

import { Application, Container, Point } from 'pixi.js';
import { animationPair, dialogueMap } from './animation';
import { sceneAssets, type Model, type Quality } from './assets';
import type { SpineSource } from './cache';
import { createEffects } from './effects';
import { createSound } from './sound';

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
}: Options) {
  signal.throwIfAborted();
  const assets = sceneAssets(source, signal, refresh);
  const config = await assets.config();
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
  const effects = createEffects(app.stage, assets, config.particle, signal);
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

  const [models, text] = await Promise.all([
    Promise.all(
      config.fileNames.map((name) => assets.loadModel(name, quality))
    ),
    assets.subtitles().catch(() => ''),
  ]);
  signal.throwIfAborted();
  const sound = createSound(assets.audio, signal);
  const main = models[0];
  const eye = main.skeleton.findBone(config.touchbone);
  const language =
    lang === 'en' && config.language.includes('en') ? 'en' : 'ch';
  const lines = dialogueMap(
    text,
    main.spineData.events.map((event) => event.name),
    language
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
    // 场景的外缘可能透明，按中心安全区域取景，竖屏时以待机眼位为中心。
    const scale = Math.max(w / 3100, h / 2000) * zoom;
    const focus = w / h < 1 ? focusX * scale : 0;
    effects.resize(w, h);
    world.scale.set(scale);
    world.position.set(
      w * (0.5 + offsetX) - focus,
      h * (0.5 + offsetY) + 1080 * scale
    );
    if (paused) app.render();
  }

  function start(model: Model, index: number, skip = false) {
    const name = config.fileNames[index];
    const intro = config.animationIndex.find(
      (item) => item.name === name
    )?.animationName;
    const has = (key: string) =>
      model.spineData.animations.some((item) => item.name === key);
    const state = model.state;
    state.clearTracks();
    model.skeleton.setToSetupPose();
    state.data.defaultMix = 0.25;
    if (intro && has(intro) && !(skip && has('Idle_01'))) {
      state.setAnimation(0, intro, !has('Idle_01'));
      if (has('Idle_01')) state.addAnimation(0, 'Idle_01', true, 0);
    } else if (has('Idle_01')) state.setAnimation(0, 'Idle_01', true);
    if (config.bgString && has(config.bgString))
      state.setAnimation(10, config.bgString, true);
    model.update(0);
  }

  models.forEach((model, index) => {
    model.autoUpdate = false;
    model.zIndex = config.indexs[index] ?? -index;
    world.addChild(model);
    if (index === 0 && eye) {
      start(model, index, true);
      focusX = eye.worldX;
    }
    start(model, index);
  });
  function intro(skip: boolean) {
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
    main.spineData.animations.map((item) => item.name)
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
    const prefix = 'Talk_' + String(nextLine).padStart(2, '0');
    if (overlay(prefix, 3)) {
      busy = true;
      nextLine = (nextLine % config.talkMax) + 1;
    }
  }

  state.addListener({
    event: (_entry: unknown, event: { data: { name: string } }) => {
      const name = event.data.name;
      if (!name.includes('MemorialLobby')) return;
      caption(lines.get(name) ?? '');
      const file = name.split('/').pop();
      if (file) sound.speak(file);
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
    if (!ready || !eye || busy) return;
    const local = main.toLocal(pointer);
    if (Math.hypot(local.x - eye.worldX, local.y - eye.worldY) > 400) return;
    hold = window.setTimeout(() => {
      if (!preferences().paused)
        patting = overlay(config.headAnimation, 5, false);
    }, 100);
  }
  function release(event: PointerEvent) {
    if (pressed !== event.pointerId) return;
    window.clearTimeout(hold);
    pressed = null;
    if (patting) {
      if (!overlay(config.headAnimationEnd, 5)) {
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
  function updateEyes(dt: number) {
    if (!eye?.parent) return;
    const target =
      looking && (preferences().tracking || patting)
        ? eye.parent.worldToLocal(main.toLocal(pointer))
        : new Point();
    // 在骨骼局部坐标系内扩大眼球活动半径，避免分辨率和画面缩放改变幅度。
    const radius = config.eyeRadius * preferences().trackingStrength;
    const weight = Math.min(1, radius / (Math.hypot(target.x, target.y) || 1));
    const smooth = 1 - Math.exp(-14 * dt);
    gaze.x += (target.x * weight - gaze.x) * smooth;
    gaze.y += (target.y * weight - gaze.y) * smooth;
    eye.x = gaze.x;
    eye.y = gaze.y;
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

  host.appendChild(canvas);
  observer.observe(host);
  app.ticker.add(() => {
    const dt = Math.min(app.ticker.deltaMS / 1000, 0.1);
    if (ready) updateEyes(dt);
    for (const model of models) model.update(dt);
    effects.update();
    if (
      !ready &&
      (state.tracks[0]?.animation?.name === 'Idle_01' ||
        !animations.has('Idle_01'))
    ) {
      ready = true;
      onIdle();
      resize();
    }
    if (busy && ![3, 4].some((i) => state.tracks[i])) {
      busy = false;
      caption('');
    }
  });
  app.start();
  syncPreferences();
  return { talk, intro, syncPreferences };
}

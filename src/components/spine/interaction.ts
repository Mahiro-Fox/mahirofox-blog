import type { Interaction } from '@/lib/content/wallpaper-schema';
import type { Model } from './runtime';

// 新版配对轨道沿用原版的末字符替换规则，例如 hand 对应 hanA。
export function eventPair(name: string) {
  return [name, name.slice(0, -1) + 'A'];
}

export function createInteractions(model: Model, events: Interaction[]) {
  const { state, skeleton } = model;
  const zones = events.map((event) => ({
    event,
    bone: skeleton.findBone(event.BoneName),
    next: event.TextIndex % event.Animations.length,
  }));
  const clicks = zones.filter((z) => z.event.ClickType === 'click');
  const dialogue = clicks.find((z) =>
    z.event.Animations.some((a) => a.startsWith('Talk_'))
  );
  let index = 0;
  let active: number[] = [];
  let held = false;
  function play(zone: (typeof zones)[number]) {
    if (active.length) return false;
    const { event, next } = zone;
    const name = event.Animations[next];
    if (!skeleton.data.findAnimation(name)) return false;
    zone.next = (next + 1) % event.Animations.length;
    held = event.ClickType === 'pointerdown' && !event.EmptyAnimation;
    eventPair(name).forEach((animation, i) => {
      if (!skeleton.data.findAnimation(animation)) return;
      const track = event.AnimationIndex + i;
      state.setAnimation(track, animation, false);
      if (!held) state.addEmptyAnimation(track, 0.5, 0);
      active.push(track);
    });
    return true;
  }
  return {
    hit(type: Interaction['ClickType'], point: { x: number; y: number }) {
      // 后添加的热区在上层，与原版 Pixi 命中顺序一致。
      const zone = zones.findLast(
        ({ event, bone }) =>
          event.ClickType === type &&
          bone &&
          Math.abs(point.x - bone.worldX) <= event.Width / 2 &&
          Math.abs(point.y - bone.worldY) <= event.Height / 2
      );
      return zone ? play(zone) : false;
    },
    talk() {
      if (dialogue) return play(dialogue);
      if (!clicks.length) return false;
      const started = play(clicks[index]);
      if (started) index = (index + 1) % clicks.length;
      return started;
    },
    release() {
      if (held)
        for (const track of active) state.setEmptyAnimation(track, 0.35);
      held = false;
    },
    finished() {
      if (held || active.some((i) => state.tracks[i])) return false;
      active = [];
      return true;
    },
    reset() {
      active = [];
      held = false;
    },
  };
}

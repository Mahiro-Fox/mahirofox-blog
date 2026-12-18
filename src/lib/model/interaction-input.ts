import { Raycaster, Vector2, Vector3, type Camera } from 'three';
import type { BoneDrag } from './bone-drag';
import type { bindContacts } from './clickable-contacts';

export interface InteractionMode {
  contacts: boolean;
  drag: boolean;
  tag: string;
}

// 捕获阶段只拦截命中的主键。空白拖动、右键和滚轮仍由 OrbitControls 处理。
export function connectInteractions(
  canvas: HTMLCanvasElement,
  camera: Camera,
  contacts: ReturnType<typeof bindContacts> | null,
  drag: BoneDrag | null
) {
  const caster = new Raycaster();
  const point = new Vector2();
  let pointer: number | null = null;
  let pending = false;
  let applied = false;
  let candidate: ReturnType<BoneDrag['pick']> = null;
  let dragging = false;
  const normal = new Vector3();
  const press = new Vector2();
  let pressedAt = 0;

  function move(event: PointerEvent) {
    if (event.pointerId !== pointer) return;
    const rect = canvas.getBoundingClientRect();
    point.set(
      (2 * (event.clientX - rect.left)) / rect.width - 1,
      1 - (2 * (event.clientY - rect.top)) / rect.height
    );
    if (
      candidate &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4
    ) {
      contacts?.release();
      pending = applied = false;
      drag?.begin(candidate);
      dragging = true;
      candidate = null;
    }
  }
  function ray() {
    camera.updateWorldMatrix(true, false);
    caster.setFromCamera(point, camera);
    return caster.ray;
  }
  function sample() {
    if (Math.abs(point.x) > 1 || Math.abs(point.y) > 1) return false;
    return contacts?.sample(ray()) ?? false;
  }
  function down(event: PointerEvent) {
    if (
      pointer !== null ||
      event.pointerType === 'touch' ||
      event.button !== 0 ||
      event.buttons !== 1
    )
      return;
    if (pending || applied) {
      contacts?.release();
      pending = applied = false;
    }
    pointer = event.pointerId;
    move(event);
    press.set(event.clientX, event.clientY);
    pressedAt = performance.now();
    candidate = drag?.pick(ray(), camera.getWorldDirection(normal)) ?? null;
    pending = sample();
    if (!candidate && !pending) {
      pointer = null;
      return;
    }
    event.stopImmediatePropagation();
    event.preventDefault();
    canvas.setPointerCapture(pointer);
  }
  function stop() {
    candidate = null;
    const id = pointer;
    pointer = null;
    if (id !== null && canvas.hasPointerCapture(id))
      canvas.releasePointerCapture(id);
  }
  function cancel() {
    stop();
    dragging = false;
    drag?.cancel();
    pending = false;
    applied = false;
    contacts?.release();
  }
  function up(event: PointerEvent) {
    if (event.pointerId !== pointer) return;
    move(event);
    stop();
    if (dragging) {
      dragging = false;
      drag?.release(ray());
      return;
    }
    // 两帧之间完成的快速点击也要被 Animator 读取一次。
    if (!pending) {
      contacts?.release();
      applied = false;
    }
  }
  function lost(event: PointerEvent) {
    if (event.pointerId === pointer) cancel();
  }
  canvas.addEventListener('pointerdown', down, true);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('lostpointercapture', lost);
  canvas.addEventListener('pointercancel', lost);
  window.addEventListener('blur', cancel);
  return {
    finish(delta: number) {
      drag?.finish(delta);
    },
    update() {
      drag?.restore();
      if (dragging) {
        drag?.move(ray());
        return;
      }
      // 重叠区域短暂等待拖动意图，单击仍保留首次命中。
      if (
        candidate &&
        ((!pending && !applied) || performance.now() - pressedAt < 120)
      )
        return;
      if (pending) {
        pending = false;
        applied = true;
        contacts?.apply();
      } else if (pointer !== null && sample()) {
        contacts?.apply();
        applied = true;
      } else if (applied) {
        contacts?.release();
        applied = false;
      }
    },
    dispose() {
      cancel();
      canvas.removeEventListener('pointerdown', down, true);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('lostpointercapture', lost);
      canvas.removeEventListener('pointercancel', lost);
      window.removeEventListener('blur', cancel);
    },
  };
}

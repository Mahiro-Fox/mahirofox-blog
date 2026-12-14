/**
 * 移动端判定。iPadOS 13+ 的 Safari 会伪装成 Macintosh，
 * 需要配合 `maxTouchPoints` 才能识别出来。
 */
export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua))
  );
}

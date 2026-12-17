export type ModelDownload = {
  stage: 'download';
  received: number;
  total: number | null;
  bundlePending?: boolean;
};

export type ModelLoadState =
  | { stage: 'catalog' | 'bundle' | 'read' | 'parse' | 'bind' | 'warmup' }
  | ModelDownload;

export type ReportLoad = (state: ModelLoadState) => void;

// 浏览器解压后的字节数可能与响应头里的压缩长度不同，此时只报告已接收量。
export function trackModelDownload(
  response: Response,
  signal: AbortSignal,
  report: (progress: ModelDownload) => void
): Response {
  const size = Number(response.headers.get('content-length'));
  const encoding = response.headers.get('content-encoding');
  const total =
    (!encoding || encoding === 'identity') &&
    Number.isSafeInteger(size) &&
    size > 0
      ? size
      : null;
  let received = 0;
  let lastUpdate = 0;
  function update() {
    if (!signal.aborted) {
      report({
        stage: 'download',
        received,
        total: total && received <= total ? total : null,
      });
    }
  }
  update();
  if (!response.body) return response;

  // 直接把流交给 blob()/arrayBuffer()，避免另存整份模型或重复请求。
  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        const now = performance.now();
        if (now - lastUpdate >= 100) {
          lastUpdate = now;
          update();
        }
        controller.enqueue(chunk);
      },
      flush: update,
    }),
    { signal }
  );
  return new Response(stream, {
    headers: { 'Content-Type': response.headers.get('content-type') ?? '' },
  });
}

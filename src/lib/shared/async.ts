/**
 * 限定并发的 map，保持结果顺序。
 *
 * 采集要同时打十几个第三方 CMS / 几十条线路，裸 Promise.all 会一次开几十个连接：
 * 既容易被对端限流（大量 502），也会把内存和 fd 顶上去。这里固定 limit 个 worker
 * 轮流取任务，失败由调用方在 fn 里自己兜住。
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  const worker = async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return results;
}

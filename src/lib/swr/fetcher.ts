import type { ActionResponse } from '@/utils/action-response';

/**
 * 把 Server Action 的 ActionResponse 解包成 SWR 可直接消费的数据。
 * 失败时抛出错误，交给 SWR 的 error 状态处理。
 */
export async function actionFetcher<T>(
  fetcher: () => Promise<ActionResponse<T>>
): Promise<T> {
  const result = await fetcher();
  if (!result.success) {
    throw new Error(result.error);
  }
  return result.data;
}

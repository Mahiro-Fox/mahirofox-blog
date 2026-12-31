'use server';

import { unstable_cache } from 'next/cache';

// 选择器和访客标题共用成功结果，失败时让下一次请求可以立即重试。
const loadFreeModels = unstable_cache(
  async () => {
    const res = await fetch(
      'https://openrouter.ai/api/frontend/v1/models/find?active=true&fmt=cards&q=free',
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}`);

    const data = (await res.json()) as {
      data?: { models?: { name?: string; slug?: string }[] };
    };
    const models = (data.data?.models ?? []).flatMap((model) =>
      model.name && model.slug ? [{ label: model.name, value: model.slug }] : []
    );
    if (!models.length) throw new Error('OpenRouter 未返回可用模型');
    return models;
  },
  ['openrouter-free-models'],
  { revalidate: 300 }
);

export async function fetchOpenRouterFreeModels() {
  try {
    return await loadFreeModels();
  } catch (err) {
    console.error('获取 OpenRouter 免费模型失败', err);
    return [];
  }
}

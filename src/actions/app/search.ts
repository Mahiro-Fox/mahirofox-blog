'use server';

import { performSearch } from '@/lib/content/search';

export async function searchContent(query: string, limit: number = 10) {
  if (!query.trim()) {
    return { success: true, results: [] };
  }

  try {
    const results = await performSearch(query, limit);
    return { success: true, results };
  } catch (error) {
    console.error('搜索失败:', error);
    return { success: false, error: 'SEARCH_FAILED' };
  }
}

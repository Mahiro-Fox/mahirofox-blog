'use client';

import { toast } from 'sonner';
import { useCallback, useState } from 'react';
import { searchContent } from '@/actions/app/search';
import { useT } from '@/i18n/dictionary-provider';
import type { SearchResult } from '@/lib/content/search';
import { debounce } from '@/utils/utils';

/**
 * Search hook
 * @returns search state and functions
 */
export function useSearch(limit = 10) {
  const [keyword, setKeyword] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const t = useT();

  const search = useCallback(
    async (query: string) => {
      if (!query.trim()) {
        setResults([]);
        return;
      }

      setIsLoading(true);
      const result = await searchContent(query, limit);
      if (result.success) {
        setResults(result.results || []);
      } else {
        console.error('搜索失败:', result.error);
        toast.error(t('search_failed'));
        setResults([]);
      }

      setIsLoading(false);
    },
    [limit, t]
  );

  const debouncedSearch = useCallback(
    (query: string) => debounce(search, 300)(query),
    [search]
  );

  const handleKeywordChange = useCallback(
    (value: string) => {
      setKeyword(value);
      debouncedSearch(value);
    },
    [debouncedSearch]
  );

  const clearSearch = useCallback(() => {
    setKeyword('');
    setResults([]);
  }, []);

  return {
    keyword,
    setKeyword: handleKeywordChange,
    results,
    isLoading,
    clearSearch,
  };
}

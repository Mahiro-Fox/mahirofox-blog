'use server';

import { cache } from 'react';
import {
  readCappedText,
  safeFetch,
  UnsafeTargetError,
} from '@/lib/shared/safe-fetch';

interface OGData {
  title: string;
  description: string;
  image: string;
  url: string;
}

const OG_MAX_BYTES = 512_000;
const OG_TIMEOUT_MS = 8_000;

export const getOGData = cache(
  async (url: string): Promise<Partial<OGData>> => {
    try {
      const { response } = await safeFetch(url, {
        headers: {
          'User-Agent': 'bot',
        },
        timeoutMs: OG_TIMEOUT_MS,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`Failed to fetch ${url}: ${response.status}`);
      }

      const html = await readCappedText(response, OG_MAX_BYTES);

      const getMetaContent = (property: string): string | undefined => {
        const regex = new RegExp(
          `<meta[^>]+(?:property|name)="${property}"[^>]+content="([^"]+)"`,
          'i'
        );
        return regex.exec(html)?.[1];
      };

      const titleMatch = /<title>(.*?)<\/title>/i.exec(html);

      return {
        title: getMetaContent('og:title') || titleMatch?.[1] || '',
        description:
          getMetaContent('og:description') ||
          getMetaContent('description') ||
          '',
        image: getMetaContent('og:image') || '',
        url,
      };
    } catch (error) {
      if (error instanceof UnsafeTargetError) {
        console.error('OG 抓取目标被拦截（协议或 IP 不可信）:', url);
      } else {
        console.error('Error fetching OG data:', error);
      }
      return { url };
    }
  }
);

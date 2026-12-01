import { NextResponse } from 'next/server';
import { getMidis, readMidiFile } from '@/lib/content/midi';
import { createLogger } from '@/utils/logger';

const logger = createLogger('MidiApi');

/** 每页默认条数 */
const DEFAULT_LIMIT = 20;
/** 每页最大条数 */
const MAX_LIMIT = 100;

/** 此接口有第三方客户端调用，所以写成了API接口，服务器内部调用的都是写成server action */

/**
 * GET /next-api/midi?page=1&limit=20&search=xxx
 *
 * 公开 MIDI 列表，分页与搜索语义对齐 adminGetMidiFiles：
 * - page 从 1 开始，越界时收敛到最后一页；
 * - limit 夹在 1..100；
 * - search 对文件名（不含 .mid）做大小写不敏感的子串匹配。
 *
 * 时长解析只需针对当前页的文件读二进制，避免整目录全量解析。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const page = Math.max(
    1,
    Math.floor(Number(searchParams.get('page') ?? 1)) || 1
  );
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(
      1,
      Math.floor(Number(searchParams.get('limit') ?? DEFAULT_LIMIT)) ||
        DEFAULT_LIMIT
    )
  );
  const search = (searchParams.get('search') ?? '').trim().toLowerCase();

  try {
    const matched = (await getMidis())
      .map((fileName) => ({
        fileName,
        name: fileName.replace(/\.mid$/i, ''),
      }))
      .filter((item) => !search || item.name.toLowerCase().includes(search))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

    const total = matched.length;
    const totalPages = Math.ceil(total / limit);
    const currentPage = totalPages > 0 ? Math.min(page, totalPages) : page;
    const start = (currentPage - 1) * limit;

    const files = await Promise.all(
      matched
        .slice(start, start + limit)
        .map((item) => readMidiFile(item.fileName))
    );

    return NextResponse.json({
      success: true,
      data: {
        files,
        pagination: {
          page: currentPage,
          limit,
          total,
          totalPages,
          hasMore: currentPage < totalPages,
        },
      },
    });
  } catch (error) {
    logger.error('获取 MIDI 列表失败', error);
    return NextResponse.json(
      { success: false, error: '获取 MIDI 列表失败' },
      { status: 500 }
    );
  }
}

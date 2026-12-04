import { MAX_FILE_SIZE, MAX_FILES_COUNT, MAX_TOTAL_SIZE } from '@/constant';
import { NextRequest, NextResponse } from 'next/server';
import { imageProcessRateLimiter } from '@/lib/auth/rate-limit';
import {
  bufferToBase64,
  getMimeType,
  ImageProcessOptions,
  ProcessedImageMetadata,
  processImageBuffer,
  ResizeFit,
  TargetFormat,
} from '@/lib/media/image/processor';

/**
 * 单张图片处理结果
 */
interface SingleImageResult {
  /** 是否成功 */
  success: boolean;
  /** 错误信息（如果失败） */
  error?: string;
  /** 错误代码（如果失败） */
  errorCode?: string;
  /** 处理后的图片元数据（如果成功） */
  metadata?: ProcessedImageMetadata;
  /** Base64 编码的图片数据（如果成功） */
  base64?: string;
  /** 原始文件名（如果提供） */
  originalName?: string;
}

/**
 * API 响应类型
 */
interface ProcessImageResponse {
  /** 是否成功 */
  success: boolean;
  /** 处理结果数组（支持批量处理） */
  results: SingleImageResult[];
  /** 总处理数量 */
  total: number;
  /** 成功数量 */
  successCount: number;
  /** 失败数量 */
  failureCount: number;
  /** 错误信息（如果有全局错误） */
  error?: string;
}

/**
 * 默认图片处理配置
 */
const DEFAULT_OPTIONS: ImageProcessOptions = {
  targetFormat: 'webp',
  quality: 80,
  keepMetadata: false,
  convertAnimation: false,
};

const VALID_FORMATS = new Set<TargetFormat>(['webp', 'png', 'jpeg', 'avif']);
const VALID_RESIZE_FITS = new Set<ResizeFit>(['cover', 'contain', 'inside']);
const MAX_RESIZE_DIMENSION = 10_000;

function errorJson(
  error: string,
  status: number,
  headers?: HeadersInit
): NextResponse<ProcessImageResponse> {
  return NextResponse.json(
    {
      success: false,
      results: [],
      total: 0,
      successCount: 0,
      failureCount: 0,
      error,
    },
    { status, headers }
  );
}

function getClientIp(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown'
  );
}

function isValidResizeDimension(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_RESIZE_DIMENSION
  );
}

function parseAndValidateOptions(
  raw: unknown
): { ok: true; options: ImageProcessOptions } | { ok: false; error: string } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '配置选项必须为 JSON 对象' };
  }

  const parsed = raw as Record<string, unknown>;
  const targetFormat =
    parsed.targetFormat !== undefined
      ? parsed.targetFormat
      : DEFAULT_OPTIONS.targetFormat;
  if (
    typeof targetFormat !== 'string' ||
    !VALID_FORMATS.has(targetFormat as TargetFormat)
  ) {
    return {
      ok: false,
      error: '不支持的目标格式，请使用 webp、png、jpeg 或 avif',
    };
  }

  const quality =
    parsed.quality !== undefined ? parsed.quality : DEFAULT_OPTIONS.quality;
  if (
    typeof quality !== 'number' ||
    !Number.isFinite(quality) ||
    quality < 1 ||
    quality > 100
  ) {
    return { ok: false, error: '质量参数必须在 1-100 之间' };
  }

  const keepMetadata =
    parsed.keepMetadata !== undefined
      ? parsed.keepMetadata
      : DEFAULT_OPTIONS.keepMetadata;
  const convertAnimation =
    parsed.convertAnimation !== undefined
      ? parsed.convertAnimation
      : DEFAULT_OPTIONS.convertAnimation;
  if (
    typeof keepMetadata !== 'boolean' ||
    typeof convertAnimation !== 'boolean'
  ) {
    return { ok: false, error: '布尔配置参数格式无效' };
  }

  let resize: ImageProcessOptions['resize'];
  if (parsed.resize !== undefined) {
    if (
      parsed.resize === null ||
      typeof parsed.resize !== 'object' ||
      Array.isArray(parsed.resize)
    ) {
      return { ok: false, error: '调整尺寸配置格式无效' };
    }
    const r = parsed.resize as Record<string, unknown>;
    if (r.width !== undefined && !isValidResizeDimension(r.width)) {
      return {
        ok: false,
        error: `调整宽度必须为 1-${MAX_RESIZE_DIMENSION} 的整数`,
      };
    }
    if (r.height !== undefined && !isValidResizeDimension(r.height)) {
      return {
        ok: false,
        error: `调整高度必须为 1-${MAX_RESIZE_DIMENSION} 的整数`,
      };
    }
    if (
      r.fit !== undefined &&
      (typeof r.fit !== 'string' || !VALID_RESIZE_FITS.has(r.fit as ResizeFit))
    ) {
      return { ok: false, error: '不支持的裁剪适配模式' };
    }
    resize = {
      width: r.width as number | undefined,
      height: r.height as number | undefined,
      fit: r.fit as ResizeFit | undefined,
    };
  }

  return {
    ok: true,
    options: {
      targetFormat: targetFormat as TargetFormat,
      quality: Math.round(quality),
      keepMetadata,
      convertAnimation,
      resize,
    },
  };
}

/**
 * POST /next-api/image/process
 *
 * 接收 multipart/form-data 表单数据，处理单张或多张图片
 */
export async function POST(
  request: NextRequest
): Promise<NextResponse<ProcessImageResponse>> {
  try {
    const rateLimit = await imageProcessRateLimiter.check(
      `image-process:${getClientIp(request)}`
    );
    if (!rateLimit.success) {
      const retryAfter = Math.max(
        1,
        Math.ceil((rateLimit.resetTime - Date.now()) / 1000)
      );
      return errorJson('请求过于频繁，请稍后再试', 429, {
        'Retry-After': String(retryAfter),
      });
    }

    // 解析 multipart/form-data
    const formData = await request.formData();

    // 提取上传的文件
    const files: File[] = [];
    formData.forEach((value, key) => {
      if (key === 'files' || key.startsWith('file')) {
        if (value instanceof File) {
          files.push(value);
        }
      }
    });

    if (files.length === 0) {
      return errorJson('未检测到上传的图片文件', 400);
    }
    if (files.length > MAX_FILES_COUNT) {
      return errorJson(`单次最多处理 ${MAX_FILES_COUNT} 张图片`, 400);
    }

    // 提取并严格校验配置选项
    let options: ImageProcessOptions = DEFAULT_OPTIONS;
    const optionsString = formData.get('options');

    if (typeof optionsString === 'string' && optionsString.length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(optionsString);
      } catch {
        return errorJson('配置选项 JSON 格式错误', 400);
      }
      const validated = parseAndValidateOptions(parsedJson);
      if (!validated.ok) {
        return errorJson(validated.error, 400);
      }
      options = validated.options;
    }

    // 检查单文件与总大小，防止超大请求体
    let totalSize = 0;
    for (const file of files) {
      if (file.size === 0) {
        return errorJson(`文件 ${file.name} 为空`, 400);
      }
      if (file.size > MAX_FILE_SIZE) {
        return errorJson(
          `文件 ${file.name} 超过 ${MAX_FILE_SIZE / 1024 / 1024}MB 限制`,
          400
        );
      }
      totalSize += file.size;
      if (totalSize > MAX_TOTAL_SIZE) {
        return errorJson(
          `总文件大小超过 ${MAX_TOTAL_SIZE / 1024 / 1024}MB 限制`,
          400
        );
      }
    }

    // 创建流式响应：逐个转换 Buffer 并交给 Sharp，避免并发把所有文件全量读入内存
    const encoder = new TextEncoder();
    const mimeType = getMimeType(options.targetFormat);
    const stream = new ReadableStream({
      async start(controller) {
        try {
          controller.enqueue(
            encoder.encode(
              JSON.stringify({ type: 'start', total: files.length }) + '\n'
            )
          );

          for (let index = 0; index < files.length; index++) {
            const file = files[index];
            const originalName = file.name || `image_${index + 1}`;
            let finalResult: SingleImageResult;

            try {
              const buffer = Buffer.from(await file.arrayBuffer());
              const result = await processImageBuffer(buffer, options);
              finalResult = {
                success: true,
                metadata: result.metadata,
                base64: bufferToBase64(result.buffer, mimeType),
                originalName,
              };
            } catch {
              finalResult = {
                success: false,
                error: '图片处理失败',
                errorCode: 'PROCESSING_FAILED',
                originalName,
              };
            }

            controller.enqueue(
              encoder.encode(
                JSON.stringify({ type: 'result', index, result: finalResult }) +
                  '\n'
              )
            );
          }

          controller.enqueue(
            encoder.encode(JSON.stringify({ type: 'done' }) + '\n')
          );
          controller.close();
        } catch (error) {
          console.error('流式处理错误:', error);
          controller.enqueue(
            encoder.encode(
              JSON.stringify({
                type: 'error',
                error:
                  error instanceof Error ? error.message : '处理过程中出错',
              }) + '\n'
            )
          );
          controller.close();
        }
      },
    });

    return new NextResponse(stream, {
      headers: {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });
  } catch (error) {
    console.error('图片处理 API 错误:', error);
    return errorJson(
      error instanceof Error ? error.message : '服务器内部错误',
      500
    );
  }
}

/**
 * GET /next-api/image/process
 *
 * 返回 API 使用说明
 */
export async function GET(): Promise<NextResponse> {
  return NextResponse.json({
    message: '图片处理 API',
    method: 'POST',
    contentType: 'multipart/form-data',
    description: '上传图片并处理（压缩、转换格式、调整尺寸等）',
    parameters: {
      files: '图片文件（支持多张，字段名为 files 或 file）',
      options: 'JSON 字符串格式的配置选项（可选）',
    },
    optionsSchema: {
      targetFormat: '目标格式：webp | png | jpeg | avif',
      quality: '压缩质量：1-100（针对 webp、jpeg、avif）',
      keepMetadata: '是否保留 EXIF 元数据：true | false',
      resize: {
        width: '目标宽度（像素，可选）',
        height: '目标高度（像素，可选）',
        fit: '适配模式：cover | contain | inside（可选，默认 cover）',
      },
      convertAnimation: '是否转换动图为动态 WebP/AVIF：true | false',
    },
    example: {
      files: ['image1.jpg', 'image2.png'],
      options: JSON.stringify({
        targetFormat: 'webp',
        quality: 80,
        keepMetadata: false,
        resize: { width: 1920, height: 1080, fit: 'cover' },
        convertAnimation: false,
      }),
    },
    response: {
      success: 'boolean',
      results: [
        {
          success: 'boolean',
          metadata: {
            width: 'number',
            height: 'number',
            format: 'string',
            size: 'number',
            isAnimated: 'boolean',
          },
          base64: 'string (data URI)',
          originalName: 'string',
        },
      ],
      total: 'number',
      successCount: 'number',
      failureCount: 'number',
    },
  });
}

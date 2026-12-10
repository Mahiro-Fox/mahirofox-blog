'use server';

import { getR2ObjectBuffer, listR2Objects } from '@/lib/cloudflare/r2';
import {
  parseFacialAnim,
  type ExpressionPreset,
} from '@/lib/experience/unity-facial';

/** 只允许读 `model/{modelname}/expression-presets/`，防止越权列举整个桶 */
const FACIAL_ANIM_PREFIX = 'uploads/model/';
const FACIAL_ANIM_SUFFIX = '/expression-presets/';
/** 单个 .anim 的体积上限，避免误传大文件时整包下载 */
const MAX_ANIM_BYTES = 2 * 1024 * 1024;

/**
 * 列出 R2 指定目录下的 Unity Facial 动画并现场解析成表情预设。
 * `prefix` 形如 `/uploads/model/eku/expression-presets/`。
 */
export async function getExpressionPresets(
  prefix: string
): Promise<ExpressionPreset[]> {
  const dir = `${prefix.replace(/^\/+/, '').replace(/\/+$/, '')}/`;
  if (
    !dir.startsWith(FACIAL_ANIM_PREFIX) ||
    !dir.endsWith(FACIAL_ANIM_SUFFIX) ||
    dir.includes('..')
  ) {
    throw new Error('表情预设目录不合法');
  }
  const files = (await listR2Objects(dir))
    .filter(
      (object) =>
        object.key.toLowerCase().endsWith('.anim') &&
        object.size <= MAX_ANIM_BYTES
    )
    .sort((a, b) => a.key.localeCompare(b.key));

  return Promise.all(
    files.map(async (object) => {
      const buffer = await getR2ObjectBuffer(object.key);
      const fileName = object.key.slice(object.key.lastIndexOf('/') + 1);
      return parseFacialAnim(fileName, buffer.toString('utf8')).preset;
    })
  );
}

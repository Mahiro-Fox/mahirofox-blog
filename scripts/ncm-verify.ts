import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { decryptNcm } from '../src/lib/audio/ncm/decrypt';
import { writeAudioTags } from '../src/lib/audio/tag-writer';

const INPUT_DIR = path.resolve(process.cwd(), '.fixtures/ncm');
const OUTPUT_DIR = path.join(INPUT_DIR, 'out');

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim();
}

async function main(): Promise<void> {
  let names: string[];
  try {
    names = (await readdir(INPUT_DIR)).filter((name) =>
      name.toLowerCase().endsWith('.ncm')
    );
  } catch {
    console.error(`找不到样本目录：${INPUT_DIR}`);
    process.exitCode = 1;
    return;
  }

  if (names.length === 0) {
    console.error(`样本目录里没有 .ncm 文件：${INPUT_DIR}`);
    process.exitCode = 1;
    return;
  }

  await mkdir(OUTPUT_DIR, { recursive: true });
  const mm = await import('music-metadata-browser');
  console.log(`NCM 验证：${names.length} 个文件\n`);

  let succeeded = 0;
  let failed = 0;

  for (const [index, name] of names.entries()) {
    const filePath = path.join(INPUT_DIR, name);
    console.log(`[${index + 1}/${names.length}] ${name}`);

    try {
      const input = new Uint8Array(await readFile(filePath));
      const started = performance.now();
      const decoded = decryptNcm(input);
      const tagged = await writeAudioTags(decoded);
      const taggedBytes = new Uint8Array(await tagged.arrayBuffer());
      const elapsed = Math.round(performance.now() - started);
      const ext = decoded.format === 'unknown' ? 'bin' : decoded.format;
      const outputName = sanitizeFileName(`${path.parse(name).name}.${ext}`);
      const outputPath = path.join(OUTPUT_DIR, outputName);
      await writeFile(outputPath, Buffer.from(taggedBytes));

      const parsed = await mm.parseBlob(tagged);
      const tags = [
        decoded.tags.title,
        decoded.tags.artists?.join(' / '),
        decoded.tags.album,
      ].filter(Boolean);
      const readBack = [
        parsed.common.title,
        parsed.common.artist,
        parsed.common.album,
      ].filter(Boolean);

      console.log(`  格式      : ${decoded.format}（元数据: ${decoded.meta?.format ?? '无'}）`);
      console.log(`  音频      : ${formatBytes(decoded.audio.length)}，耗时 ${elapsed}ms`);
      console.log(`  标签      : ${tags.length > 0 ? tags.join(' / ') : '无'}`);
      console.log(
        `  标签回读  : ${readBack.length > 0 ? readBack.join(' / ') : '无'}，封面 ${parsed.common.picture?.length ?? 0} 张`
      );
      console.log(
        `  封面      : ${
          decoded.picture
            ? `${decoded.picture.mime}，${formatBytes(decoded.picture.data.length)}`
            : '无'
        }`
      );
      console.log(
        `  警告      : ${decoded.warnings.length > 0 ? decoded.warnings.join('；') : '无'}`
      );
      console.log(
        `  输出      : ${path.relative(process.cwd(), outputPath)}（${formatBytes(taggedBytes.length)}）`
      );
      succeeded += 1;
    } catch (error) {
      failed += 1;
      console.error(
        `  失败      : ${error instanceof Error ? error.message : String(error)}`
      );
    }

    console.log('');
  }

  console.log(`完成：${succeeded} 成功，${failed} 失败`);
  if (failed > 0) process.exitCode = 1;
}

void main();

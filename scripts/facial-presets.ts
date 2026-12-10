/**
 * 把 Unity 的 Facial 动画（.anim）烘焙成表情预设 JSON。
 *
 * 用法：
 *   pnpm facial-presets <动画目录> [输出文件]
 *
 * 默认输出到 `public/expression-presets/<目录名小写>.json`，例如：
 *   pnpm facial-presets "D:/VRChatProjects/eku-cake/Assets/sep-neko-ya/Eku/Animation/Facial" public/expression-presets/eku.json
 *
 * 解析规则见 `src/lib/experience/unity-facial.ts`。
 * 页面默认会在加载模型时直接读取 public 下的 .anim 目录（见 server action
 * `getExpressionPresets`），这个脚本只用于离线生成 / 检查 JSON。
 */
import fs from 'fs/promises';
import path from 'path';
import {
  parseFacialAnim,
  type ExpressionPreset,
} from '@/lib/experience/unity-facial';

async function main() {
  const [inputArg, outputArg] = process.argv.slice(2);
  if (!inputArg) {
    console.error('用法：pnpm facial-presets <动画目录> [输出文件]');
    process.exit(1);
  }

  const inputDir = path.resolve(inputArg);
  const outputFile = path.resolve(
    outputArg ??
      path.join(
        'public/expression-presets',
        `${path.basename(inputDir).toLowerCase()}.json`
      )
  );

  const files = (await fs.readdir(inputDir))
    .filter((file) => file.toLowerCase().endsWith('.anim'))
    .sort();
  if (files.length === 0) {
    console.error(`目录里没有 .anim：${inputDir}`);
    process.exit(1);
  }

  const presets: ExpressionPreset[] = [];
  let animated = 0;
  for (const file of files) {
    const text = await fs.readFile(path.join(inputDir, file), 'utf8');
    const result = parseFacialAnim(file, text);
    animated += result.animated;

    presets.push(result.preset);
    console.log(
      `${result.preset.name}: ${Object.keys(result.preset.values).length} 个非零 morph`
    );
  }

  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  await fs.writeFile(outputFile, `${JSON.stringify(presets, null, 2)}\n`);

  console.log(`\n共 ${presets.length} 个预设 → ${outputFile}`);
  if (animated > 0) {
    console.log(
      `注意：有 ${animated} 条曲线在第 0 帧之后仍有变化，脚本只取了第 0 帧`
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

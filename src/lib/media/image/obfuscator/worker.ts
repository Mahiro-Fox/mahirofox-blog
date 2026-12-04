/** 创建图片混淆 Worker；保留字面量 URL，便于打包器静态识别 */
export function createImageObfuscatorWorker(): Worker {
  return new Worker(new URL('./image-obfuscator.worker.ts', import.meta.url), {
    type: 'module',
  });
}

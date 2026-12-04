/**
 * 图片混淆公共 API。
 * 具体实现位于 ./image/obfuscator，这里只保留稳定的入口。
 */
export {
  deobfuscateImageData,
  obfuscateImageData,
} from './image/obfuscator/core';

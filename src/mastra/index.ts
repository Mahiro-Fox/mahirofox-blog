import { Mastra } from '@mastra/core';
import { createAssistant } from './agents/assistant';
import { createMovieCollector } from './agents/movie-collector';
import { getStorage } from './storage';

// Mastra 实例惰性单例：next build(standalone) 会在构建期执行 server 模块顶层，
// 若顶层实例化会连锁触发 getStorage() 读取缺失的运行时 env 而失败；故延迟到
// 首次调用（server 运行时，容器已注入 env）才创建。
let mastraInstance: Mastra | undefined;

const getMastra = (): Mastra => {
  if (!mastraInstance) {
    mastraInstance = new Mastra({
      agents: {
        assistant: createAssistant(),
        'movie-collector': createMovieCollector(),
      },
      // 工具由各 agent 自己持有（见 src/mastra/tools/index.ts），
      // 不再往实例上挂一份：实例级注册表只吃 Mastra 原生 Tool，而工具是 AI SDK 形状。
      storage: getStorage(),
    });
  }
  return mastraInstance;
};

// Server Action / 页面通过 getMastra().getAgent('assistant') 获取 Agent 实例
const assistantAgent = () => getMastra().getAgent('assistant');

// 后台采集 agent（写库仍需走 server action，见 AGENTS.md「影视模块」）
const movieCollectorAgent = () => getMastra().getAgent('movie-collector');

export { getMastra, assistantAgent, movieCollectorAgent };

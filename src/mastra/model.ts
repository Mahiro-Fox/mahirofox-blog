import { requiredEnv } from '@/config';

/**
 * DeepSeek 走 OpenAI 兼容端点。
 *
 * 模型对象必须在运行时（创建 agent 时）构造，不能在模块顶层固化：
 * next build 阶段读到的是构建期的 env（通常是空值），会让 agent 一直用空 key。
 */
export const createDeepseekModel = () =>
  ({
    url: 'https://api.deepseek.com/v1',
    id: 'deepseek/deepseek-chat',
    apiKey: requiredEnv('DEEPSEEK_API_KEY'),
  }) as const;

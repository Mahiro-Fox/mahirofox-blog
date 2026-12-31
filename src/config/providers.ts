export type ProviderValue = 'deepseek' | 'openrouter';

export interface ModelSelection {
  provider: ProviderValue;
  model?: string;
}

interface Provider {
  label: string;
  value: ProviderValue;
  models: { label: string; value: string }[];
  lockedWhenNoAuth?: boolean;
}

// 全站都会导入配置，远程模型列表由标准对话的选择器按需加载。
export const PROVIDERS: Provider[] = [
  {
    label: 'OpenRouter (Free)',
    value: 'openrouter',
    models: [],
  },
  {
    label: 'DeepSeek',
    value: 'deepseek',
    models: [
      {
        label: 'DeepSeek-V4.1-Flash',
        value: 'deepseek-flash',
      },
      // {
      //   label: 'DeepSeek V4 Pro',
      //   value: 'deepseek-v4-pro',
      // },
    ],
    lockedWhenNoAuth: true,
  },
];

export const DEFAULT_PROVIDER = 'openrouter';

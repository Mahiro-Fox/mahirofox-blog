import { PROVIDERS, type ModelSelection } from '@/config';
import { ChatStatus } from 'ai';
import { Brain, Lock } from 'lucide-react';
import useSWR from 'swr';
import { useEffect, useState } from 'react';
import { fetchOpenRouterFreeModels } from '@/actions/app/free-models';
import { PromptInputSubmit } from '@/components/ai-elements/prompt-input';
import { Button } from '@/components/shadcn-ui/button';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/shadcn-ui/select';
import { Toggle } from '@/components/shadcn-ui/toggle';
import { useT } from '@/i18n/dictionary-provider';

/**
 * 模型选择器 + 停止/发送按钮。
 * variant='agent'：隐藏 provider/思考配置，仅保留停止/发送按钮（模式切换由 ModeSwitch 负责）。
 */
export function ModelSelector({
  provider,
  onProviderChange,
  thinking,
  onThinkingChange,
  isUserAuth,
  status,
  isBusy,
  input,
  onStop,
  t,
  variant = 'full',
}: {
  provider: ModelSelection | undefined;
  onProviderChange: (provider: ModelSelection) => void;
  thinking: boolean;
  onThinkingChange: (thinking: boolean) => void;
  isUserAuth: boolean;
  status: ChatStatus;
  isBusy: boolean;
  input: string;
  onStop: () => void;
  t: ReturnType<typeof useT>;
  variant?: 'full' | 'agent';
}) {
  // Agent 不需要模型列表，已选 DeepSeek 时也等用户展开选择器再加载。
  const [opened, setOpened] = useState(false);
  const needsModels =
    variant === 'full' && (provider?.provider === 'openrouter' || opened);
  const {
    data: freeModels,
    error,
    isValidating,
    mutate,
  } = useSWR(
    needsModels ? 'openrouter-free-models' : null,
    () => fetchOpenRouterFreeModels(),
    {
      revalidateOnFocus: false,
      dedupingInterval: 60_000,
      shouldRetryOnError: false,
    }
  );
  const loadFailed =
    needsModels && !isValidating && (!!error || freeModels?.length === 0);

  useEffect(() => {
    if (provider?.provider !== 'openrouter' || !freeModels?.length) return;
    if (freeModels.some((model) => model.value === provider.model)) return;
    onProviderChange({ provider: 'openrouter', model: freeModels[0].value });
  }, [provider, freeModels, onProviderChange]);

  return (
    <>
      {variant === 'full' && (
        <div className="flex items-center gap-2">
          <Select
            value={provider?.model ? JSON.stringify(provider) : ''}
            onOpenChange={() => setOpened(true)}
            onValueChange={(value) => {
              if (value) onProviderChange(JSON.parse(value));
            }}
            disabled={isBusy || !provider}
          >
            <SelectTrigger className="cursor-pointer transition-opacity disabled:cursor-not-allowed disabled:opacity-50">
              <SelectValue
                placeholder={t(
                  loadFailed ? 'chat.models_unavailable' : 'chat.loading'
                )}
              >
                {provider?.provider === 'openrouter' && !freeModels?.length
                  ? provider.model
                  : undefined}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {PROVIDERS.map((provider) => {
                const isLocked = provider.lockedWhenNoAuth && !isUserAuth;
                const models =
                  provider.value === 'openrouter'
                    ? (freeModels ?? [])
                    : provider.models;
                return (
                  <SelectGroup key={provider.value}>
                    <SelectLabel>{provider.label}</SelectLabel>
                    {provider.value === 'openrouter' &&
                      isValidating &&
                      !models.length && (
                        <SelectLabel>{t('chat.loading')}</SelectLabel>
                      )}
                    {models.map((model) => (
                      <SelectItem
                        key={model.value}
                        value={JSON.stringify({
                          provider: provider.value,
                          model: model.value,
                        })}
                        disabled={isLocked}
                        className="cursor-pointer"
                      >
                        <span className="flex items-center gap-1">
                          {isLocked && <Lock className="h-3 w-3" />}
                          {model.label}
                          {isLocked && (
                            <span className="text-muted-foreground text-xs">
                              ({t('chat.deepseek_locked')})
                            </span>
                          )}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                );
              })}
            </SelectContent>
          </Select>

          {loadFailed && (
            <Button
              type="button"
              variant="outline"
              onClick={() => void mutate()}
            >
              {t('chat.retry')}
            </Button>
          )}

          {/* 思考模式开关（仅 DeepSeek 生效） */}
          {provider?.provider === 'deepseek' && (
            <Toggle
              pressed={thinking}
              onPressedChange={onThinkingChange}
              disabled={isBusy}
              variant="outline"
              size="sm"
              aria-label={t('chat.thinking_mode')}
              className="hover:bg-secondary/10 cursor-pointer transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Brain />
              <span className="text-xs">{t('chat.thinking_mode')}</span>
            </Toggle>
          )}
        </div>
      )}

      {status === 'streaming' ? (
        <button
          type="button"
          onClick={() => onStop()}
          className="bg-secondary text-secondary-foreground hover:bg-secondary/80 cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium transition-colors"
        >
          {t('chat.stop')}
        </button>
      ) : (
        <PromptInputSubmit
          className="cursor-pointer"
          status={status}
          disabled={
            (variant === 'full' && !provider?.model) ||
            (input.trim() === '' && !isBusy)
          }
        />
      )}
    </>
  );
}

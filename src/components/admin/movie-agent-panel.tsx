'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { AlertCircle, Bot, Eraser } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import {
  Message,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message';
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  type PromptInputMessage,
} from '@/components/ai-elements/prompt-input';
import { Button } from '@/components/shadcn-ui/button';
import { Spinner } from '@/components/shared/spinner';
import { CMS_SOURCES } from '@/lib/movies/cms-sources';
import { cn } from '@/utils/utils';

/**
 * 影视采集 agent 对话面板（后台）。
 *
 * 走 /next-api/admin/movie-agent（SSE）：agent 可以搜采集源、验线路、查标签词表，
 * 但它没有写库工具——落库仍然由人在采集面板点「导入」。
 *
 * 与前台 /chat 共用 `components/ai-elements`：Conversation 负责滚动与自动吸底，
 * Message/MessageResponse 负责气泡与 Markdown 渲染，PromptInput 负责输入与发送。
 * 面板很窄（默认 460px），靠 overflow-wrap:anywhere 保证 agent 贴出来的整条 m3u8
 * 地址（没有空格可断）不会撑破父容器。
 *
 * draftPrompt 用于「批量检测」之后自动填入失效清单，但**不发送**：
 * 提示词先进输入框，由用户确认、补充后手动发送。
 * 父组件用 key 控制重新挂载，避免上一轮对话串味。
 */
export function MovieAgentPanel({
  draftPrompt,
  className,
  placeholder = '问点什么，比如：帮我找《星际穿越》的可用线路',
}: {
  draftPrompt?: string;
  className?: string;
  placeholder?: string;
}) {
  const transport = useMemo(
    () => new DefaultChatTransport({ api: '/next-api/admin/movie-agent' }),
    []
  );

  const { messages, sendMessage, status, stop, error, setMessages } = useChat({
    transport,
  });

  const isBusy = status === 'submitted' || status === 'streaming';
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 只把提示词填进输入框，不发请求；提交后 PromptInput 会重置表单，输入框随之清空
  useEffect(() => {
    if (!draftPrompt) return;
    const textarea = textareaRef.current;
    if (textarea && !textarea.value) textarea.value = draftPrompt;
  }, [draftPrompt]);

  const handleSubmit = (message: PromptInputMessage) => {
    const text = message.text.trim();
    if (!text || isBusy) return;
    sendMessage({ text });
  };

  return (
    <div className={cn('flex h-full min-h-0 flex-col', className)}>
      <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Bot className="text-muted-foreground h-4 w-4 shrink-0" />
          <span className="text-sm font-medium">采集 agent</span>
          <span
            className={cn(
              'h-1.5 w-1.5 shrink-0 rounded-full',
              isBusy ? 'animate-pulse bg-amber-500' : 'bg-emerald-500'
            )}
          />
          <span className="text-muted-foreground truncate text-xs">
            {isBusy ? '检索中…' : '只读，不改库'}
          </span>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          title="清空对话"
          disabled={messages.length === 0 || isBusy}
          onClick={() => setMessages([])}
        >
          <Eraser />
        </Button>
      </div>

      <Conversation className="bg-muted/30 rounded-lg border">
        <ConversationContent className="gap-4 p-3">
          {messages.length === 0 ? (
            <ConversationEmptyState
              icon={<Bot className="h-6 w-6" />}
              title="采集 agent 待命"
              description={`它会自己去 ${CMS_SOURCES.length} 个采集源里搜，找不到会换关键词再试；只读，不会直接改库。`}
            />
          ) : (
            messages.map((message) => (
              <Message
                key={message.id}
                from={message.role}
                className="animate-in fade-in slide-in-from-bottom-2 duration-300"
              >
                <MessageContent>
                  {message.parts.map((part, index) =>
                    part.type === 'text' ? (
                      <MessageResponse
                        key={index}
                        // 长链接不换行会直接溢出，面板只有 400 多像素宽
                        className="[&_a]:break-all [&_code]:break-all [&_p]:[overflow-wrap:anywhere]"
                      >
                        {part.text}
                      </MessageResponse>
                    ) : null
                  )}
                </MessageContent>
              </Message>
            ))
          )}

          {status === 'submitted' && (
            <Message
              from="assistant"
              className="animate-in fade-in duration-200"
            >
              <MessageContent>
                <div className="text-muted-foreground flex items-center gap-2 text-xs">
                  <Spinner className="size-3" />
                  正在检索采集源、校验线路…
                </div>
              </MessageContent>
            </Message>
          )}

          {error && (
            <div className="border-destructive/30 bg-destructive/10 text-destructive mx-auto flex items-center gap-2 rounded-md border px-3 py-2 text-xs">
              <AlertCircle className="size-3.5 shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                请求失败：{error.message || '未知错误'}
              </span>
            </div>
          )}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <PromptInput onSubmit={handleSubmit} className="mt-2 shrink-0">
        <PromptInputBody>
          <PromptInputTextarea
            ref={textareaRef}
            placeholder={placeholder}
            disabled={isBusy}
            className="max-h-32 min-h-10 text-sm"
          />
        </PromptInputBody>
        <PromptInputFooter>
          <span className="text-muted-foreground text-[11px]">
            Enter 发送 · Shift+Enter 换行
          </span>
          <PromptInputSubmit status={status} onStop={stop} />
        </PromptInputFooter>
      </PromptInput>
    </div>
  );
}

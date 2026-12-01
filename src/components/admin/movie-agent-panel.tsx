'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { AlertCircle, Bot, SquarePen, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteMovieAgentConversation,
  getMovieAgentConversation,
  listMovieAgentConversations,
} from '@/actions/admin/agent-conversations';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/shadcn-ui/select';
import { Spinner } from '@/components/shared/spinner';
import { MAX_CONTEXT_TOKENS } from '@/lib/ai/tokens';
import { CMS_SOURCES } from '@/lib/movies/cms-sources';
import { cn } from '@/utils/utils';

const NEW_CONVERSATION_VALUE = '__new__';

/** 把 413 的 JSON 错误转成可读文案；其他错误原样返回 */
function formatChatError(error: Error): string {
  try {
    const parsed = JSON.parse(error.message) as {
      estimatedTokens?: number;
      limit?: number;
    };
    if (typeof parsed.estimatedTokens === 'number') {
      return `上下文超出上限（${parsed.estimatedTokens}/${parsed.limit ?? MAX_CONTEXT_TOKENS} tokens），请新建一个对话继续。`;
    }
  } catch {
    // 非 JSON 错误，走原文案
  }
  return error.message || '未知错误';
}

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
 * 会话按 kind=movie-collect + 管理员 id 落库：
 * - replayLatest：采集页挂载时回放最近一条会话；
 * - 默认：弹窗挂载即新对话，第一次发送时才创建会话（标题取首句截断）。
 *
 * draftPrompt 用于「批量检测」之后自动填入失效清单，但**不发送**：
 * 提示词先进输入框，由用户确认、补充后手动发送。
 * 父组件用 key 控制重新挂载，避免上一轮对话串味。
 */
export function MovieAgentPanel({
  draftPrompt,
  replayLatest = false,
  className,
  placeholder = '问点什么，比如：帮我找《星际穿越》的可用线路',
}: {
  draftPrompt?: string;
  replayLatest?: boolean;
  className?: string;
  placeholder?: string;
}) {
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [summaries, setSummaries] = useState<ConversationSummary[]>([]);
  const [switching, setSwitching] = useState(false);
  const [panelError, setPanelError] = useState<string>();

  const refreshSummaries = useCallback(async () => {
    const result = await listMovieAgentConversations();
    if (result.success) setSummaries(result.data);
    return result.success ? result.data : [];
  }, []);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/next-api/admin/movie-agent',
        body: () => ({ conversationId }),
      }),
    [conversationId]
  );

  const { messages, sendMessage, status, stop, error, setMessages } = useChat({
    transport,
    onFinish: ({ message, isAbort }) => {
      if (isAbort) return;

      // 新会话第一次回答后，服务端会把 conversationId 塞进 metadata
      const metadata = message.metadata as
        | { conversationId?: string }
        | undefined;
      const nextId = metadata?.conversationId;
      if (nextId && nextId !== conversationId) {
        setConversationId(nextId);
        void refreshSummaries();
      }
    },
  });

  const isBusy = status === 'submitted' || status === 'streaming';
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const loadedRef = useRef(false);

  const openConversation = useCallback(
    async (id: string) => {
      setSwitching(true);
      setPanelError(undefined);
      try {
        const result = await getMovieAgentConversation(id);
        if (!result.success) {
          setPanelError(result.error);
          return;
        }
        if (!result.data) {
          await refreshSummaries();
          return;
        }
        setMessages(result.data.messages);
        setConversationId(result.data.id);
      } finally {
        setSwitching(false);
      }
    },
    [refreshSummaries, setMessages]
  );

  // 只把提示词填进输入框，不发请求；提交后 PromptInput 会重置表单，输入框随之清空
  useEffect(() => {
    if (!draftPrompt) return;
    const textarea = textareaRef.current;
    if (textarea && !textarea.value) textarea.value = draftPrompt;
  }, [draftPrompt]);

  // 挂载时拉一次历史；采集页额外回放最近一条
  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;

    void (async () => {
      const list = await refreshSummaries();
      if (!replayLatest) return;
      const latest = list[0];
      if (latest) await openConversation(latest.id);
    })();
  }, [openConversation, refreshSummaries, replayLatest]);

  const handleSubmit = (message: PromptInputMessage) => {
    const text = message.text.trim();
    if (!text || isBusy) return;
    sendMessage({ text });
  };

  const handleNewConversation = () => {
    setMessages([]);
    setConversationId(undefined);
    setPanelError(undefined);
  };

  const handleDeleteConversation = async () => {
    if (!conversationId) return;
    if (!window.confirm('删除当前对话？该操作不可恢复。')) return;

    const result = await deleteMovieAgentConversation(conversationId);
    if (!result.success) {
      setPanelError(result.error);
      return;
    }
    setMessages([]);
    setConversationId(undefined);
    setPanelError(undefined);
    await refreshSummaries();
  };

  const errorText = panelError ?? (error ? formatChatError(error) : undefined);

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
            {isBusy ? '检索中…' : switching ? '加载中…' : '只读，不改库'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Select
            value={conversationId ?? NEW_CONVERSATION_VALUE}
            onValueChange={(value) => {
              if (value === NEW_CONVERSATION_VALUE) handleNewConversation();
              else void openConversation(value);
            }}
            disabled={isBusy || switching || summaries.length === 0}
          >
            <SelectTrigger className="h-7 w-40 text-xs">
              <SelectValue placeholder="新对话" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NEW_CONVERSATION_VALUE}>新对话</SelectItem>
              {summaries.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="新建对话"
            disabled={isBusy}
            onClick={handleNewConversation}
          >
            <SquarePen />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            title="删除当前对话"
            disabled={!conversationId || isBusy || switching}
            onClick={() => void handleDeleteConversation()}
          >
            <Trash2 />
          </Button>
        </div>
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

          {errorText && (
            <div className="border-destructive/30 bg-destructive/10 text-destructive mx-auto flex items-center gap-2 rounded-md border px-3 py-2 text-xs">
              <AlertCircle className="size-3.5 shrink-0" />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                请求失败：{errorText}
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

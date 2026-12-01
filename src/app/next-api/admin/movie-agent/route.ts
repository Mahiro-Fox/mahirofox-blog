import crypto from 'crypto';
import { movieCollectorAgent } from '@/mastra';
import { conversationStore } from '@/store/conversation-store';
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessage,
} from 'ai';
import { CONVERSATION_KINDS } from '@/constant/conversation';
import { deriveConversationTitle } from '@/lib/ai/title';
import { estimateTokens, MAX_CONTEXT_TOKENS } from '@/lib/ai/tokens';
import { requirePermission } from '@/lib/auth/permissions';

export const runtime = 'nodejs';

/**
 * 后台影视采集 agent（流式）。
 *
 * 为什么这里是 Route Handler 而不是 Server Action：必须逐字吐 SSE，
 * Server Action 只能请求-响应。流式属于 AGENTS.md 里写明的例外，
 * 其余后台读写一律走 server action。
 *
 * 鉴权用的是 admin 会话（requirePermission → admin-session cookie），
 * 与前台 /next-api/mastra-chat 的 user JWT 是两套身份，不可混用。
 */
export async function POST(req: Request) {
  const permission = await requirePermission('movies:create');
  if (!permission.allowed) {
    return (
      permission.response ??
      Response.json({ error: '权限不足' }, { status: 403 })
    );
  }

  const userId = permission.user?.id;
  if (!userId) {
    return Response.json({ error: '未登录或登录已过期' }, { status: 401 });
  }

  let messages: UIMessage[];
  let conversationId: string | undefined;
  try {
    const body = (await req.json()) as {
      messages?: UIMessage[];
      conversationId?: string;
    };
    messages = body.messages ?? [];
    conversationId = body.conversationId;
  } catch {
    return Response.json({ error: '请求体不是合法的 JSON' }, { status: 400 });
  }

  const estimatedTokens = estimateTokens(messages);
  if (estimatedTokens > MAX_CONTEXT_TOKENS) {
    return Response.json(
      {
        error: 'Context limit exceeded',
        estimatedTokens,
        limit: MAX_CONTEXT_TOKENS,
      },
      { status: 413 }
    );
  }

  // 会话归属校验：传了 id 但不是当前管理员的采集会话，就当作新会话处理
  const kind = CONVERSATION_KINDS.MOVIE_COLLECT;
  let activeConversationId: string;
  try {
    const existing = conversationId
      ? await conversationStore.get(userId, conversationId, kind)
      : null;
    if (existing) {
      activeConversationId = existing.id;
    } else {
      const created = await conversationStore.create(
        userId,
        deriveConversationTitle(messages),
        kind
      );
      activeConversationId = created.id;
    }
  } catch (error) {
    console.error('movie-agent 会话初始化失败:', error);
    return Response.json(
      { error: '会话初始化失败，请稍后重试' },
      { status: 500 }
    );
  }

  // agent 启动失败（缺 Key、上游 5xx 等）要返回结构化 JSON，别让 useChat 只拿到空 500
  try {
    const agent = movieCollectorAgent();
    const result = await agent.stream(messages as never);

    // agent 的 textStream 只吐增量文本；这里桥接成 ai@7 的 UIMessage 流，
    // 前台/后台的 useChat 才能用同一套协议消费。
    const partId = crypto.randomUUID();
    const stream = createUIMessageStream({
      generateId: () => crypto.randomUUID(),
      execute: async ({ writer }) => {
        // start 携带 conversationId，前端 onFinish 读取后更新当前会话与历史列表
        writer.write({
          type: 'start',
          messageMetadata: { conversationId: activeConversationId },
        });
        writer.write({ type: 'text-start', id: partId });

        const reader = result.textStream.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          writer.write({ type: 'text-delta', id: partId, delta: value });
        }

        writer.write({ type: 'text-end', id: partId });
      },
      onEnd: async ({ messages: responseMessages, isAborted }) => {
        if (isAborted) return;

        try {
          await conversationStore.saveMessages(
            userId,
            activeConversationId,
            [...messages, ...responseMessages],
            kind
          );
        } catch (error) {
          // 持久化失败不影响本次响应
          console.error('movie-agent 持久化对话失败:', error);
        }
      },
      onError: (error) => {
        console.error('movie-agent 流式响应中断:', error);
        return '采集 agent 响应中断，请重试';
      },
    });

    return createUIMessageStreamResponse({ stream });
  } catch (error) {
    console.error('movie-agent 启动失败:', error);
    return Response.json(
      { error: '采集 agent 启动失败，请稍后重试' },
      { status: 502 }
    );
  }
}

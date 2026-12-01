import crypto from 'crypto';
import type { UIMessage } from 'ai';
import { CONVERSATION_KINDS } from '@/constant/conversation';
import { goFetch } from '@/lib/integrations/go-api';

/**
 * 对话存储（Go/PostgreSQL 版）
 *
 * 存储只负责落盘与读取：每一次读写都通过 goFetch 转发到 Go 后端的
 * /api/conversations 端点（Infostore conversations 表，messages 为 jsonb）。
 * 会话按 userId + kind 隔离：kind 区分前台聊天与各 agent，新增 agent 时扩展常量即可。
 * 会话标题由调用方在创建时决定（前台由统一标题 server action 生成，采集 agent 取首句截断）。
 *
 * 身份：Go 端 /api/conversations 仅需内部密钥，用户隔离通过显式透传的 userId 参数完成
 * （Next 侧已完成鉴权并传入 userId），故本模块方法不接收 ActionContext。
 *
 * 注意：本模块仅用于 Server 端（API route / Server Action）。
 * 类型定义见 src/types/conversation.ts。
 */

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUUID(value: string): boolean {
  return UUID_V4_REGEX.test(value);
}

function validateIds(userId: string, conversationId?: string): void {
  if (!isValidUUID(userId)) {
    throw new Error('Invalid userId format');
  }
  if (conversationId && !isValidUUID(conversationId)) {
    throw new Error('Invalid conversationId format');
  }
}

function isNotFound(e: unknown): boolean {
  return e instanceof Error && / 404/.test(e.message);
}

function kindQuery(kind: ConversationKind): string {
  return `kind=${encodeURIComponent(kind)}`;
}

export const conversationStore = {
  async create(
    userId: string,
    title = '新对话',
    kind: ConversationKind = CONVERSATION_KINDS.CHAT
  ): Promise<Conversation> {
    validateIds(userId);

    const now = new Date().toISOString();
    const conversation: Conversation = {
      id: crypto.randomUUID(),
      userId,
      kind,
      title,
      createdAt: now,
      updatedAt: now,
      messages: [],
    };

    await goFetch<void>(`/api/conversations/${conversation.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        userId,
        kind,
        title: conversation.title,
        messages: [],
      }),
    });

    return conversation;
  },

  async get(
    userId: string,
    conversationId: string,
    kind: ConversationKind = CONVERSATION_KINDS.CHAT
  ): Promise<Conversation | null> {
    validateIds(userId, conversationId);

    try {
      return await goFetch<Conversation>(
        `/api/conversations/${conversationId}?userId=${userId}&${kindQuery(kind)}`
      );
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  },

  async listByUser(
    userId: string,
    kind: ConversationKind = CONVERSATION_KINDS.CHAT
  ): Promise<ConversationSummary[]> {
    validateIds(userId);
    return goFetch<ConversationSummary[]>(
      `/api/conversations?userId=${userId}&${kindQuery(kind)}`
    );
  },

  async saveMessages(
    userId: string,
    conversationId: string,
    messages: UIMessage[],
    kind: ConversationKind = CONVERSATION_KINDS.CHAT
  ): Promise<void> {
    validateIds(userId, conversationId);

    // 保留已有标题（前台由标题 action 更新，采集 agent 在创建时写入），
    // 未写入标题的会话维持「新对话」。
    const existing = await this.get(userId, conversationId, kind);
    const title =
      existing && existing.title !== '新对话' ? existing.title : '新对话';

    await goFetch<void>(`/api/conversations/${conversationId}`, {
      method: 'PUT',
      body: JSON.stringify({ userId, kind, title, messages }),
    });
  },

  async delete(
    userId: string,
    conversationId: string,
    kind: ConversationKind = CONVERSATION_KINDS.CHAT
  ): Promise<void> {
    validateIds(userId, conversationId);

    try {
      await goFetch<void>(
        `/api/conversations/${conversationId}?userId=${userId}&${kindQuery(kind)}`,
        { method: 'DELETE', parseJson: false }
      );
    } catch (e) {
      // 会话不存在也算删除成功
      if (!isNotFound(e)) throw e;
    }
  },

  async updateTitle(
    userId: string,
    conversationId: string,
    title: string,
    kind: ConversationKind = CONVERSATION_KINDS.CHAT
  ): Promise<void> {
    validateIds(userId, conversationId);

    await goFetch<void>(`/api/conversations/${conversationId}`, {
      method: 'PATCH',
      parseJson: false,
      body: JSON.stringify({ userId, kind, title }),
    });
  },
};

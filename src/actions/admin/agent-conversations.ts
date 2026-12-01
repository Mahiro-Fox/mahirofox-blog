'use server';

import { conversationStore } from '@/store/conversation-store';
import { CONVERSATION_KINDS } from '@/constant/conversation';
import {
  withActionPermission,
  type ActionResponse,
} from '@/utils/action-response';

/*
 * 采集 agent 的会话历史读写。
 *
 * 与前台 conversation-actions 的区别：这里走后台 admin 权限体系，用管理员 id 做隔离；
 * kind=movie-collect，避免后续其他 agent / 前台聊天记录混在一起。
 */

const MOVIE_AGENT_PERMISSION = 'movies:create' as const;

/** 列出当前管理员的采集 agent 会话摘要 */
export async function listMovieAgentConversations(): Promise<
  ActionResponse<ConversationSummary[]>
> {
  return withActionPermission(MOVIE_AGENT_PERMISSION, async (user) => {
    const data = await conversationStore.listByUser(
      user.id,
      CONVERSATION_KINDS.MOVIE_COLLECT
    );
    return { success: true, data };
  });
}

/** 读取一条采集 agent 会话（含消息）；不存在返回 null */
export async function getMovieAgentConversation(
  conversationId: string
): Promise<ActionResponse<Conversation | null>> {
  return withActionPermission(MOVIE_AGENT_PERMISSION, async (user) => {
    const data = await conversationStore.get(
      user.id,
      conversationId,
      CONVERSATION_KINDS.MOVIE_COLLECT
    );
    return { success: true, data };
  });
}

/** 删除一条采集 agent 会话 */
export async function deleteMovieAgentConversation(
  conversationId: string
): Promise<ActionResponse<undefined>> {
  return withActionPermission(
    MOVIE_AGENT_PERMISSION,
    async (user) => {
      await conversationStore.delete(
        user.id,
        conversationId,
        CONVERSATION_KINDS.MOVIE_COLLECT
      );
      return { success: true, data: undefined };
    },
    { rateLimitKey: 'movies:agent-conversation' }
  );
}

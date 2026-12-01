/**
 * 会话类型：区分前台聊天与各 agent 的会话历史。
 * 字符串与后端 model.ConversationKind* 常量保持一致。
 */
export const CONVERSATION_KINDS: Record<string, ConversationKind> = {
  CHAT: 'chat',
  MOVIE_COLLECT: 'movie-collect',
} as const;

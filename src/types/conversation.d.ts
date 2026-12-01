/**
 * AI 对话类型
 *
 * 数据落盘在 Go 后端 /api/conversations，取数逻辑见 src/store/conversation-store.ts。
 */

type ConversationKind = 'chat' | 'movie-collect';

interface Conversation {
  id: string;
  userId: string;
  kind: ConversationKind;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: import('ai').UIMessage[];
}

interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
}

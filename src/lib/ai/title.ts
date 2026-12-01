import type { UIMessage } from 'ai';

/**
 * 取首条用户消息的第一句作为会话标题，截断到 24 字。
 * 采集 agent 不接 AI 标题生成，用首句足够区分历史会话。
 */
export function deriveConversationTitle(messages: UIMessage[]): string {
  const text = messages
    .filter((message) => message.role === 'user')
    .flatMap((message) => message.parts)
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join(' ')
    .trim();

  const firstSentence = text.split(/[。！？!?\n]/)[0]?.trim() ?? '';
  return (firstSentence || '新对话').slice(0, 24);
}

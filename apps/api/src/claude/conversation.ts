import type Anthropic from '@anthropic-ai/sdk';

/**
 * A message's content: plain text, or a list of blocks. With tools, one
 * assistant message can hold a text block and a tool_use block, and both
 * must stay in the history for Claude to have the full context.
 */
export type MessageContent = Anthropic.MessageParam['content'];

export function addUserMessage(
  messages: Anthropic.MessageParam[],
  content: MessageContent,
): void {
  messages.push({ role: 'user', content });
}

export function addAssistantMessage(
  messages: Anthropic.MessageParam[],
  content: MessageContent,
): void {
  messages.push({ role: 'assistant', content });
}

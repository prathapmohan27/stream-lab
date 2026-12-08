import type Anthropic from '@anthropic-ai/sdk';

export function addUserMessage(
  messages: Anthropic.MessageParam[],
  text: string,
): void {
  messages.push({ role: 'user', content: text });
}

export function addAssistantMessage(
  messages: Anthropic.MessageParam[],
  text: string,
): void {
  messages.push({ role: 'assistant', content: text });
}

import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { addAssistantMessage, addUserMessage } from './conversation.js';

const MODEL = 'claude-haiku-4-5';

interface Conversation {
  system?: string;
  messages: Anthropic.MessageParam[];
}

@Injectable()
export class ClaudeService {
  private readonly client: Anthropic;
  // In-memory history per conversation; lost on restart.
  private readonly conversations = new Map<string, Conversation>();
  // Used when a request or conversation sets no system prompt of its own.
  private readonly defaultSystem?: string;

  constructor(config: ConfigService) {
    // Falls back to the SDK's own credential lookup (ANTHROPIC_API_KEY env, `ant auth login` profile).
    const apiKey = config.get<string>('ANTHROPIC_API_KEY');
    this.client = apiKey ? new Anthropic({ apiKey }) : new Anthropic();
    this.defaultSystem =
      config.get<string>('CLAUDE_SYSTEM_PROMPT') || undefined;
  }

  /** Starts a conversation; its system prompt applies to every turn. */
  startConversation(system?: string): string {
    const id = randomUUID();
    this.conversations.set(id, { system, messages: [] });
    return id;
  }

  getConversation(id: string): Conversation {
    const conversation = this.conversations.get(id);
    if (!conversation) {
      throw new NotFoundException(`Conversation ${id} not found`);
    }
    return conversation;
  }

  /** Adds the user's text, asks Claude with the full history, and records the answer. */
  async sendMessage(id: string, text: string): Promise<string> {
    const { system, messages } = this.getConversation(id);
    addUserMessage(messages, text);
    try {
      const answer = await this.chat(messages, system);
      addAssistantMessage(messages, answer);
      return answer;
    } catch (error) {
      // Drop the unanswered turn so the history keeps alternating user/assistant.
      messages.pop();
      throw error;
    }
  }

  /**
   * Like sendMessage, but yields the answer's text as it arrives. The turn is
   * recorded only once the answer is complete; if the stream fails or the
   * caller stops reading, the user's message is dropped again.
   */
  async *sendMessageStream(id: string, text: string): AsyncGenerator<string> {
    const { system, messages } = this.getConversation(id);
    addUserMessage(messages, text);
    let answer = '';
    let completed = false;
    try {
      for await (const chunk of this.chatStream(messages, system)) {
        answer += chunk;
        yield chunk;
      }
      addAssistantMessage(messages, answer);
      completed = true;
    } finally {
      if (!completed) {
        // Drop the unanswered turn so the history keeps alternating user/assistant.
        messages.pop();
      }
    }
  }

  async chat(
    messages: Anthropic.MessageParam[],
    system?: string,
    stopSequences?: string[],
  ): Promise<string> {
    const response = await this.client.beta.messages.create(
      this.params(messages, system, stopSequences),
    );
    assertNotRefused(response);

    return response.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('');
  }

  /**
   * Stateless, with tools: returns Claude's whole reply, every content block
   * included (text, tool_use), so the caller can keep it in the history as is
   * and act on the tool calls.
   */
  async createMessage(
    messages: Anthropic.MessageParam[],
    tools: Anthropic.Tool[],
    system?: string,
  ): Promise<{
    content: Anthropic.Beta.BetaContentBlock[];
    stop_reason: Anthropic.Beta.BetaMessage['stop_reason'];
  }> {
    const response = await this.client.beta.messages.create({
      ...this.params(messages, system),
      // Left out when empty: the API rejects `tools: []` for nothing.
      tools: tools.length ? tools : undefined,
    });
    assertNotRefused(response);
    return { content: response.content, stop_reason: response.stop_reason };
  }

  /**
   * Yields the answer's text as Claude writes it. Stopping the generator early
   * (e.g. the client disconnected) aborts the request to the API.
   */
  async *chatStream(
    messages: Anthropic.MessageParam[],
    system?: string,
    stopSequences?: string[],
  ): AsyncGenerator<string> {
    const stream = this.client.beta.messages.stream(
      this.params(messages, system, stopSequences),
    );
    let finished = false;
    try {
      for await (const event of stream) {
        if (
          event.type === 'content_block_delta' &&
          event.delta.type === 'text_delta'
        ) {
          yield event.delta.text;
        }
      }
      assertNotRefused(await stream.finalMessage());
      finished = true;
    } finally {
      if (!finished) {
        stream.abort();
      }
    }
  }

  private params(
    messages: Anthropic.MessageParam[],
    system?: string,
    stopSequences?: string[],
  ) {
    return {
      model: MODEL,
      max_tokens: 1000,
      system: system || this.defaultSystem,
      messages,
      // Claude stops as soon as it writes any of these; left out of the request when unset.
      stop_sequences: stopSequences?.length ? stopSequences : undefined,
      // If Claude's safety classifiers decline, the API retries on a fallback model.
      // betas: ['server-side-fallback-2026-07-01'],
      // fallbacks: 'default',
    };
  }
}

function assertNotRefused(response: Anthropic.Beta.BetaMessage): void {
  if (response.stop_reason === 'refusal') {
    throw new Error(
      `Claude declined the request (${response.stop_details?.category ?? 'unknown'})`,
    );
  }
}

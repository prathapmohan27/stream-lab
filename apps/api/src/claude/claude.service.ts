import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { addAssistantMessage, addUserMessage } from './conversation.js';

const MODEL = 'claude-haiku-4-5';

/**
 * The course's get_text_edit_schema: the text editor is a tool Anthropic
 * defines, so a request only names its version (`type`) and `name`; Claude
 * already knows its commands and inputs. The version depends on the model:
 * Claude 3 models use the older one.
 */
export function textEditorTool(model: string): Anthropic.Beta.BetaToolUnion {
  return model.startsWith('claude-3')
    ? { type: 'text_editor_20250124', name: 'str_replace_editor' }
    : { type: 'text_editor_20250728', name: 'str_replace_based_edit_tool' };
}

/** The web search tool's options, as the course sets them. */
export interface WebSearchOptions {
  /** The most searches Claude may run in one turn. */
  max_uses?: number;
  /** Search only these domains, like ["nih.gov"]. */
  allowed_domains?: string[];
}

/**
 * Web search runs on Anthropic's servers: we only name it, and its queries
 * and results come back as blocks in Claude's reply. web_search_20250305 is
 * the version for this server's model; Claude 4.6 and later also take
 * web_search_20260318, which filters results with code before reading them.
 */
export function webSearchTool(options: WebSearchOptions): Anthropic.Beta.BetaToolUnion {
  return {
    type: 'web_search_20250305',
    name: 'web_search',
    ...(options.max_uses !== undefined ? { max_uses: options.max_uses } : {}),
    ...(options.allowed_domains?.length ? { allowed_domains: options.allowed_domains } : {}),
  };
}

/** Tools Anthropic defines, which a request can ask for by name. */
export interface BuiltInTools {
  textEditor?: boolean;
  webSearch?: WebSearchOptions;
}

/** A request's tools: ours, plus the built-in ones asked for. */
function withBuiltInTools(
  tools: Anthropic.Tool[],
  builtIn: BuiltInTools,
): Anthropic.Beta.BetaToolUnion[] {
  return [
    ...tools,
    ...(builtIn.textEditor ? [textEditorTool(MODEL)] : []),
    ...(builtIn.webSearch ? [webSearchTool(builtIn.webSearch)] : []),
  ];
}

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
    builtIn: BuiltInTools = {},
  ): Promise<{
    content: Anthropic.Beta.BetaContentBlock[];
    stop_reason: Anthropic.Beta.BetaMessage['stop_reason'];
  }> {
    const allTools = withBuiltInTools(tools, builtIn);
    const response = await this.client.beta.messages.create({
      ...this.params(messages, system),
      // Left out when empty: the API rejects `tools: []` for nothing.
      tools: allTools.length ? allTools : undefined,
    });
    assertNotRefused(response);
    return { content: response.content, stop_reason: response.stop_reason };
  }

  /**
   * Streamed createMessage: yields each stream event as Claude writes the
   * reply, tool input included, then the whole reply. With `eager`, every tool
   * gets `eager_input_streaming: true` (fine-grained tool calling): the API
   * stops buffering and validating each tool argument before sending it, so
   * input_json_delta chunks arrive as they're generated instead of in bursts.
   * The cost is that the input may not be valid JSON, so the SDK's error for
   * that becomes an `invalid_json` event instead of a broken stream.
   */
  async *createMessageStream(
    messages: Anthropic.MessageParam[],
    tools: Anthropic.Tool[],
    eager: boolean,
    system?: string,
    builtIn: BuiltInTools = {},
  ): AsyncGenerator<ToolStreamEvent> {
    const started = Date.now();
    const t = () => Date.now() - started;
    const stream = this.client.beta.messages.stream({
      ...this.params(messages, system),
      // Room for long tool inputs, like a whole article.
      max_tokens: 4000,
      // eager_input_streaming is for our own tools: the built-in ones
      // inputs are defined by Anthropic.
      tools: emptyToUndefined(
        withBuiltInTools(
          tools.map((tool) => (eager ? { ...tool, eager_input_streaming: true } : tool)),
          builtIn,
        ),
      ),
    });
    let finished = false;
    try {
      for await (const event of stream) {
        switch (event.type) {
          case 'content_block_start':
            if (event.content_block.type === 'tool_use') {
              const { id, name } = event.content_block;
              yield { type: 'block_start', t: t(), index: event.index, block: 'tool_use', id, name };
            } else if (event.content_block.type === 'text') {
              yield { type: 'block_start', t: t(), index: event.index, block: 'text' };
            }
            break;
          case 'content_block_delta':
            if (event.delta.type === 'text_delta') {
              yield { type: 'text', t: t(), index: event.index, text: event.delta.text };
            } else if (event.delta.type === 'input_json_delta') {
              yield {
                type: 'input_json',
                t: t(),
                index: event.index,
                partial_json: event.delta.partial_json,
                snapshot: inputSnapshot(stream.currentMessage, event.index),
              };
            }
            break;
          case 'content_block_stop':
            yield { type: 'block_stop', t: t(), index: event.index };
            break;
        }
      }
      const response = await stream.finalMessage();
      assertNotRefused(response);
      finished = true;
      yield { type: 'done', t: t(), content: response.content, stop_reason: response.stop_reason };
    } catch (error) {
      // Typed API errors (rate limit, auth, ...) are not bad JSON.
      const invalidJson =
        error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError);
      yield {
        type: 'error',
        t: t(),
        invalid_json: invalidJson,
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (!finished) {
        stream.abort();
      }
    }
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

/** One line of POST /claude/messages/stream. `t` is ms since the request started. */
export type ToolStreamEvent =
  | { type: 'block_start'; t: number; index: number; block: 'text' }
  | { type: 'block_start'; t: number; index: number; block: 'tool_use'; id: string; name: string }
  | { type: 'text'; t: number; index: number; text: string }
  | {
      type: 'input_json';
      t: number;
      index: number;
      /** The chunk of the tool's input JSON in this event. */
      partial_json: string;
      /** All the input so far, parsed by the SDK's partial-JSON parser. */
      snapshot: unknown;
    }
  | { type: 'block_stop'; t: number; index: number }
  | {
      type: 'done';
      t: number;
      content: Anthropic.Beta.BetaContentBlock[];
      stop_reason: Anthropic.Beta.BetaMessage['stop_reason'];
    }
  | { type: 'error'; t: number; invalid_json: boolean; message: string };

/**
 * The tool input received so far, as the SDK parses it. The stream has
 * already added the current event to its snapshot by the time we see it.
 * Parsing can fail on input that isn't valid JSON; the stream reports that
 * itself when the block ends.
 */
function inputSnapshot(message: Anthropic.Beta.BetaMessage | undefined, index: number): unknown {
  const block = message?.content[index];
  if (block?.type !== 'tool_use') return undefined;
  try {
    return block.input;
  } catch {
    return undefined;
  }
}

/** The API rejects `tools: []`, so an empty list is left out. */
function emptyToUndefined<T>(list: T[]): T[] | undefined {
  return list.length ? list : undefined;
}

function assertNotRefused(response: Anthropic.Beta.BetaMessage): void {
  if (response.stop_reason === 'refusal') {
    throw new Error(
      `Claude declined the request (${response.stop_details?.category ?? 'unknown'})`,
    );
  }
}

import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic, { toFile } from '@anthropic-ai/sdk';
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

/**
 * The course's code execution tool: Claude writes Python and shell commands
 * and runs them in a sandboxed container on Anthropic's servers, with no
 * network access, so files go in with container_upload blocks (Files API ids)
 * and come out as file ids too. code_execution_20250825 is the version the
 * course uses on this server's model.
 */
export const CODE_EXECUTION_TOOL: Anthropic.Beta.BetaToolUnion = {
  type: 'code_execution_20250825',
  name: 'code_execution',
};

/** Code execution's options. */
export interface CodeExecutionOptions {
  /**
   * A container from an earlier reply, to carry on where it stopped: its
   * files, installed packages and outputs are still there. Needed to resume
   * after a pause_turn.
   */
  container?: string;
}

/** Tools Anthropic defines, which a request can ask for by name. */
export interface BuiltInTools {
  textEditor?: boolean;
  webSearch?: WebSearchOptions;
  codeExecution?: CodeExecutionOptions;
}

/** Enough room for code execution's code, its output and the analysis after it. */
const CODE_EXECUTION_MAX_TOKENS = 8000;

/** A request's tools: ours, plus the built-in ones asked for. */
function withBuiltInTools(
  tools: Anthropic.Tool[],
  builtIn: BuiltInTools,
): Anthropic.Beta.BetaToolUnion[] {
  return [
    ...tools,
    ...(builtIn.textEditor ? [textEditorTool(MODEL)] : []),
    ...(builtIn.webSearch ? [webSearchTool(builtIn.webSearch)] : []),
    ...(builtIn.codeExecution ? [CODE_EXECUTION_TOOL] : []),
  ];
}

/** The course's extended thinking settings. */
export interface ThinkingOptions {
  /** Most tokens Claude may spend reasoning before it answers: at least 1,024. */
  budget_tokens: number;
}

export const MIN_THINKING_BUDGET = 1024;
/** Above this, a request takes long enough that it should be streamed. */
export const MAX_THINKING_BUDGET = 16000;

/**
 * Extended thinking as the course turns it on: `type: "enabled"` with a
 * budget, and max_tokens raised to the budget plus 1,000, since thinking
 * counts toward max_tokens and the answer needs room too. This is the form
 * this server's model (Claude Haiku 4.5) takes. Claude 4.7 and later reject
 * it with a 400 and use `{ type: "adaptive" }` with an effort level instead.
 */
export function thinkingParams(thinking: ThinkingOptions): {
  thinking: Anthropic.Beta.BetaThinkingConfigParam;
  max_tokens: number;
} {
  return {
    thinking: { type: 'enabled', budget_tokens: thinking.budget_tokens },
    max_tokens: thinking.budget_tokens + 1000,
  };
}

/**
 * The course's prompt caching: where to put cache breakpoints. A breakpoint
 * caches everything before it, rendered in the order tools, system, messages,
 * and a later request reads the cache only if everything up to the
 * breakpoint is identical. A request can have at most 4; these make 3.
 */
export interface CacheOptions {
  /** A breakpoint on the last tool: caches every tool definition. */
  tools?: boolean;
  /** A breakpoint on the system prompt: caches the tools and the system prompt. */
  system?: boolean;
  /**
   * A breakpoint on the last block of the last message: caches the whole
   * conversation so far, so the next turn reads it back and pays full price
   * only for what it adds.
   */
  messages?: boolean;
  /** How long an entry lives unused: 5 minutes (the default) or 1 hour, which costs more to write. */
  ttl?: '5m' | '1h';
}

function cacheControl(ttl: CacheOptions['ttl']): Anthropic.Beta.BetaCacheControlEphemeral {
  return ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
}

/**
 * Adds the cache breakpoints as the course does, on copies, so the caller's
 * tools and messages are left alone. The tools get one on the last tool. The
 * system prompt and the last message are turned into the long form, a list of
 * blocks, since a plain string has no field for cache_control. A breakpoint
 * whose prefix (everything before it, summed) is under the model's minimum
 * (4,096 tokens for Claude Haiku 4.5) caches nothing, and no error says so.
 */
export function withCacheBreakpoints(
  tools: Anthropic.Beta.BetaToolUnion[],
  system: string | undefined,
  messages: Anthropic.MessageParam[],
  cache: CacheOptions,
): {
  tools: Anthropic.Beta.BetaToolUnion[];
  system?: string | Anthropic.Beta.BetaTextBlockParam[];
  messages: Anthropic.MessageParam[];
} {
  const control = cacheControl(cache.ttl);
  const last = tools.at(-1);
  return {
    tools:
      cache.tools && last
        ? [...tools.slice(0, -1), { ...last, cache_control: control } as Anthropic.Beta.BetaToolUnion]
        : tools,
    system:
      cache.system && system ? [{ type: 'text', text: system, cache_control: control }] : system,
    messages: cache.messages ? withMessageBreakpoint(messages, control) : messages,
  };
}

/**
 * Puts a breakpoint on the last block of the last message. Thinking blocks
 * can't carry one, so a message ending in one is left as it is, and so is a
 * system message.
 */
function withMessageBreakpoint(
  messages: Anthropic.MessageParam[],
  control: Anthropic.Beta.BetaCacheControlEphemeral,
): Anthropic.MessageParam[] {
  const last = messages.at(-1);
  // A mid-conversation system message has content of its own kind: leave it alone.
  if (!last || last.role === 'system') return messages;
  const content: Anthropic.ContentBlockParam[] =
    typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
  const block = content.at(-1);
  if (!block || block.type === 'thinking' || block.type === 'redacted_thinking') return messages;
  return [
    ...messages.slice(0, -1),
    { ...last, content: [...content.slice(0, -1), { ...block, cache_control: control } as Anthropic.ContentBlockParam] },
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
    thinking?: ThinkingOptions,
    cache: CacheOptions = {},
  ): Promise<{
    content: Anthropic.Beta.BetaContentBlock[];
    stop_reason: Anthropic.Beta.BetaMessage['stop_reason'];
    usage?: Usage;
    /** With code execution: the container it ran in, to reuse in the next request. */
    container?: { id: string; expires_at: string };
  }> {
    const params = this.params(messages, system);
    const cached = withCacheBreakpoints(withBuiltInTools(tools, builtIn), params.system, messages, cache);
    const withThinking = thinking ? thinkingParams(thinking) : undefined;
    const response = await this.client.beta.messages.create({
      ...params,
      ...withThinking,
      max_tokens: Math.max(
        withThinking?.max_tokens ?? params.max_tokens,
        builtIn.codeExecution ? CODE_EXECUTION_MAX_TOKENS : 0,
      ),
      container: builtIn.codeExecution?.container,
      system: cached.system,
      messages: cached.messages,
      // Left out when empty: the API rejects `tools: []` for nothing.
      tools: emptyToUndefined(cached.tools),
    });
    assertNotRefused(response);
    return {
      content: response.content,
      stop_reason: response.stop_reason,
      usage: usageOf(response),
      ...(response.container
        ? { container: { id: response.container.id, expires_at: response.container.expires_at } }
        : {}),
    };
  }

  /**
   * The Files API: uploads a file once and returns its metadata, whose id
   * later requests use in place of the file's bytes, in a document, image or
   * container_upload block. Files stay until they are deleted.
   */
  async uploadFile(filename: string, mediaType: string, data: Buffer): Promise<Anthropic.FileMetadata> {
    return this.client.files.upload({ file: await toFile(data, filename, { type: mediaType }) });
  }

  /** The newest files first, up to 100. */
  async listFiles(): Promise<Anthropic.FileMetadata[]> {
    const page = await this.client.files.list({ limit: 100 });
    return page.data;
  }

  fileMetadata(id: string): Promise<Anthropic.FileMetadata> {
    return this.client.files.retrieveMetadata(id);
  }

  /**
   * A file's bytes. Only files a tool made, like code execution's plots, can
   * be downloaded; for an uploaded file the API answers 400
   * (file_not_downloadable).
   */
  async downloadFile(id: string): Promise<{ metadata: Anthropic.FileMetadata; body: ArrayBuffer }> {
    const [metadata, response] = await Promise.all([
      this.client.files.retrieveMetadata(id),
      this.client.files.download(id),
    ]);
    return { metadata, body: await response.arrayBuffer() };
  }

  async deleteFile(id: string): Promise<void> {
    await this.client.files.delete(id);
  }

  /**
   * Streamed createMessage: yields each stream event as Claude writes the
   * reply, tool input included, then the whole reply. With `eager`, every tool
   * gets `eager_input_streaming: true` (fine-grained tool calling): the API
   * stops buffering and validating each tool argument before sending it, so
   * input_json_delta chunks arrive as they're generated instead of in bursts.
   * The cost is that the input may not be valid JSON, so the SDK's error for
   * that becomes an `invalid_json` event instead of a broken stream.
   * With `thinking`, Claude's reasoning streams first, as thinking blocks.
   */
  async *createMessageStream(
    messages: Anthropic.MessageParam[],
    tools: Anthropic.Tool[],
    eager: boolean,
    system?: string,
    builtIn: BuiltInTools = {},
    thinking?: ThinkingOptions,
  ): AsyncGenerator<ToolStreamEvent> {
    const started = Date.now();
    const t = () => Date.now() - started;
    const withThinking = thinking ? thinkingParams(thinking) : undefined;
    const stream = this.client.beta.messages.stream({
      ...this.params(messages, system),
      thinking: withThinking?.thinking,
      // Room for long tool inputs, like a whole article, and for the thinking budget.
      max_tokens: Math.max(4000, withThinking?.max_tokens ?? 0),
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
            } else if (event.content_block.type === 'thinking') {
              yield { type: 'block_start', t: t(), index: event.index, block: 'thinking' };
            } else if (event.content_block.type === 'redacted_thinking') {
              // Arrives whole: there are no deltas for encrypted thinking.
              const { data } = event.content_block;
              yield { type: 'block_start', t: t(), index: event.index, block: 'redacted_thinking', data };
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
            } else if (event.delta.type === 'thinking_delta') {
              yield { type: 'thinking', t: t(), index: event.index, thinking: event.delta.thinking };
            } else if (event.delta.type === 'signature_delta') {
              // Sent once, just before the thinking block stops.
              yield { type: 'signature', t: t(), index: event.index, signature: event.delta.signature };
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
      yield {
        type: 'done',
        t: t(),
        content: response.content,
        stop_reason: response.stop_reason,
        usage: usageOf(response),
      };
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
  | { type: 'block_start'; t: number; index: number; block: 'text' | 'thinking' }
  | { type: 'block_start'; t: number; index: number; block: 'tool_use'; id: string; name: string }
  | {
      type: 'block_start';
      t: number;
      index: number;
      block: 'redacted_thinking';
      /** The encrypted reasoning: opaque, sent back to the API as is. */
      data: string;
    }
  | { type: 'text'; t: number; index: number; text: string }
  | { type: 'thinking'; t: number; index: number; thinking: string }
  | { type: 'signature'; t: number; index: number; signature: string }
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
      usage?: Usage;
    }
  | { type: 'error'; t: number; invalid_json: boolean; message: string };

/**
 * What a reply cost. `thinking_tokens` is the part of output_tokens spent
 * reasoning. With prompt caching, input_tokens counts only what came after
 * the last breakpoint; cache_creation_input_tokens were written to the cache
 * (at 1.25x the input price, 2x for a 1-hour entry) and
 * cache_read_input_tokens read from it (at 0.1x).
 */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  thinking_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

function usageOf(response: Anthropic.Beta.BetaMessage): Usage | undefined {
  const usage = response.usage;
  if (!usage) return undefined;
  return {
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    thinking_tokens: usage.output_tokens_details?.thinking_tokens,
    cache_creation_input_tokens: usage.cache_creation_input_tokens ?? undefined,
    cache_read_input_tokens: usage.cache_read_input_tokens ?? undefined,
  };
}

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

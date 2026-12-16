import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import {
  BuiltInTools,
  CacheOptions,
  ClaudeService,
  MAX_THINKING_BUDGET,
  MIN_THINKING_BUDGET,
  ThinkingOptions,
  WebSearchOptions,
} from './claude.service.js';

class ChatDto {
  messages!: Anthropic.MessageParam[];
  system?: string;
  stop_sequences?: string[];
}

class CreateMessageDto {
  messages!: Anthropic.MessageParam[];
  tools?: Anthropic.Tool[];
  system?: string;
  /** Add the text editor tool, in the version this server's model takes. */
  text_editor?: boolean;
  /** Add the web search tool with these options. */
  web_search?: WebSearchOptions;
  /** Add the code execution tool; `container` reuses an earlier reply's container. */
  code_execution?: { container?: string };
  /** Turn on extended thinking with this budget. */
  thinking?: ThinkingOptions;
  /** Prompt caching: breakpoints on the last tool, the system prompt and the last message. */
  cache?: CacheOptions;
}

class CreateMessageStreamDto extends CreateMessageDto {
  /** Turn on eager_input_streaming (fine-grained tool calling) for every tool. */
  eager?: boolean;
}

class StartConversationDto {
  system?: string;
}

class SendMessageDto {
  text!: string;
}

@Controller('claude')
export class ClaudeController {
  constructor(private readonly claude: ClaudeService) {}

  /** Stateless: the caller sends the whole history. */
  @Post('chat')
  async chat(@Body() body: ChatDto): Promise<{ reply: string }> {
    return {
      reply: await this.claude.chat(
        body.messages,
        body.system,
        stopSequences(body),
      ),
    };
  }

  /**
   * Stateless, with tools: replies with Claude's content blocks as they are
   * (text and tool_use) and the stop reason, instead of just the text.
   */
  @Post('messages')
  @HttpCode(200)
  async createMessage(@Body() body: CreateMessageDto) {
    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      throw new BadRequestException('messages must be a non-empty array');
    }
    const tools = body.tools ?? [];
    if (!Array.isArray(tools)) {
      throw new BadRequestException('tools must be an array');
    }
    return this.claude.createMessage(
      body.messages,
      tools,
      body.system,
      builtInTools(body),
      thinking(body.thinking),
      cache(body.cache),
    );
  }

  /**
   * Stateless, with tools, streamed: one JSON object per line (NDJSON) for
   * each stream event, tool input chunks included, then a `done` line with
   * the whole reply. A failure after the stream started is an `error` line.
   */
  @Post('messages/stream')
  @HttpCode(200)
  createMessageStream(@Body() body: CreateMessageStreamDto): AsyncGenerator<string> {
    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      throw new BadRequestException('messages must be a non-empty array');
    }
    const tools = body.tools ?? [];
    if (!Array.isArray(tools)) {
      throw new BadRequestException('tools must be an array');
    }
    if (body.eager !== undefined && typeof body.eager !== 'boolean') {
      throw new BadRequestException('eager must be a boolean');
    }
    return ndjson(
      this.claude.createMessageStream(
        body.messages,
        tools,
        body.eager ?? false,
        body.system,
        builtInTools(body),
        thinking(body.thinking),
      ),
    );
  }

  /** Stateless, streamed: the reply's text is sent as plain text as Claude writes it. */
  @Post('chat/stream')
  @HttpCode(200)
  chatStream(@Body() body: ChatDto): AsyncGenerator<string> {
    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      throw new BadRequestException('messages must be a non-empty array');
    }
    return this.claude.chatStream(
      body.messages,
      body.system,
      stopSequences(body),
    );
  }

  /** Starts a conversation whose history the server keeps. */
  @Post('conversations')
  startConversation(@Body() body?: StartConversationDto): { id: string } {
    const system = body?.system;
    if (system !== undefined && typeof system !== 'string') {
      throw new BadRequestException('system must be a string');
    }
    return { id: this.claude.startConversation(system) };
  }

  @Post('conversations/:id/messages')
  async sendMessage(
    @Param('id') id: string,
    @Body() body: SendMessageDto,
  ): Promise<{ reply: string }> {
    if (typeof body?.text !== 'string' || body.text.trim() === '') {
      throw new BadRequestException('text must be a non-empty string');
    }
    return { reply: await this.claude.sendMessage(id, body.text) };
  }

  /** Streamed: the reply's text is sent as plain text as Claude writes it. */
  @Post('conversations/:id/messages/stream')
  @HttpCode(200)
  sendMessageStream(
    @Param('id') id: string,
    @Body() body: SendMessageDto,
  ): AsyncGenerator<string> {
    if (typeof body?.text !== 'string' || body.text.trim() === '') {
      throw new BadRequestException('text must be a non-empty string');
    }
    return this.claude.sendMessageStream(id, body.text);
  }

  @Get('conversations/:id')
  getConversation(@Param('id') id: string): {
    system?: string;
    messages: Anthropic.MessageParam[];
  } {
    return this.claude.getConversation(id);
  }
}

async function* ndjson(events: AsyncIterable<unknown>): AsyncGenerator<string> {
  for await (const event of events) {
    yield JSON.stringify(event) + '\n';
  }
}

function builtInTools(body: CreateMessageDto): BuiltInTools {
  if (body.text_editor !== undefined && typeof body.text_editor !== 'boolean') {
    throw new BadRequestException('text_editor must be a boolean');
  }
  return {
    textEditor: body.text_editor ?? false,
    webSearch: webSearch(body.web_search),
    codeExecution: codeExecution(body.code_execution),
  };
}

function codeExecution(value: unknown): BuiltInTools['codeExecution'] {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequestException('code_execution must be an object');
  }
  const { container } = value as Record<string, unknown>;
  if (container !== undefined && (typeof container !== 'string' || container === '')) {
    throw new BadRequestException('code_execution.container must be a non-empty string');
  }
  return { container: container as string | undefined };
}

function webSearch(value: unknown): WebSearchOptions | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequestException('web_search must be an object');
  }
  const { max_uses, allowed_domains } = value as Record<string, unknown>;
  if (max_uses !== undefined && (!Number.isInteger(max_uses) || (max_uses as number) < 1)) {
    throw new BadRequestException('web_search.max_uses must be a whole number above 0');
  }
  if (
    allowed_domains !== undefined &&
    (!Array.isArray(allowed_domains) || !allowed_domains.every((d) => typeof d === 'string'))
  ) {
    throw new BadRequestException('web_search.allowed_domains must be an array of strings');
  }
  return {
    max_uses: max_uses as number | undefined,
    allowed_domains: allowed_domains as string[] | undefined,
  };
}

function thinking(value: unknown): ThinkingOptions | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequestException('thinking must be an object');
  }
  const { budget_tokens } = value as Record<string, unknown>;
  if (
    !Number.isInteger(budget_tokens) ||
    (budget_tokens as number) < MIN_THINKING_BUDGET ||
    (budget_tokens as number) > MAX_THINKING_BUDGET
  ) {
    throw new BadRequestException(
      `thinking.budget_tokens must be a whole number from ${MIN_THINKING_BUDGET} to ${MAX_THINKING_BUDGET}`,
    );
  }
  return { budget_tokens: budget_tokens as number };
}

function cache(value: unknown): CacheOptions | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequestException('cache must be an object');
  }
  const { tools, system, messages, ttl } = value as Record<string, unknown>;
  for (const [name, flag] of [['tools', tools], ['system', system], ['messages', messages]] as const) {
    if (flag !== undefined && typeof flag !== 'boolean') {
      throw new BadRequestException(`cache.${name} must be a boolean`);
    }
  }
  if (ttl !== undefined && ttl !== '5m' && ttl !== '1h') {
    throw new BadRequestException('cache.ttl must be "5m" or "1h"');
  }
  return {
    tools: tools as boolean | undefined,
    system: system as boolean | undefined,
    messages: messages as boolean | undefined,
    ttl,
  };
}

function stopSequences(body: ChatDto | undefined): string[] | undefined {
  const value = body?.stop_sequences;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((s) => typeof s === 'string')) {
    throw new BadRequestException('stop_sequences must be an array of strings');
  }
  return value;
}

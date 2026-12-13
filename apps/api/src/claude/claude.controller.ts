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
import { ClaudeService } from './claude.service.js';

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
    return this.claude.createMessage(body.messages, tools, body.system, textEditor(body));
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
        textEditor(body),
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

function textEditor(body: CreateMessageDto): boolean {
  if (body.text_editor !== undefined && typeof body.text_editor !== 'boolean') {
    throw new BadRequestException('text_editor must be a boolean');
  }
  return body.text_editor ?? false;
}

function stopSequences(body: ChatDto | undefined): string[] | undefined {
  const value = body?.stop_sequences;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((s) => typeof s === 'string')) {
    throw new BadRequestException('stop_sequences must be an array of strings');
  }
  return value;
}

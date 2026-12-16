import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import {
  ClaudeService,
  textEditorTool,
  webSearchTool,
  withCacheBreakpoints,
  type ToolStreamEvent,
} from './claude.service.js';

const reply = (text: string) => ({
  stop_reason: 'end_turn',
  content: [{ type: 'text', text }],
});

describe('ClaudeService multi-turn', () => {
  let service: ClaudeService;
  let create: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    service = new ClaudeService(
      new ConfigService({ ANTHROPIC_API_KEY: 'test' }),
    );
    create = vi.fn();
    (service as any).client = { beta: { messages: { create } } };
  });

  it('sends the full history on the follow-up turn', async () => {
    create
      .mockResolvedValueOnce(reply('Quantum computing uses qubits.'))
      .mockResolvedValueOnce(reply('It exploits superposition.'));

    const id = service.startConversation();
    await service.sendMessage(id, 'Define quantum computing in one sentence');
    const answer = await service.sendMessage(id, 'Write another sentence');

    expect(answer).toBe('It exploits superposition.');
    expect(service.getConversation(id).messages).toEqual([
      { role: 'user', content: 'Define quantum computing in one sentence' },
      { role: 'assistant', content: 'Quantum computing uses qubits.' },
      { role: 'user', content: 'Write another sentence' },
      { role: 'assistant', content: 'It exploits superposition.' },
    ]);
  });

  it('drops the user turn when the call fails', async () => {
    create.mockRejectedValueOnce(new Error('boom'));
    const id = service.startConversation();

    await expect(service.sendMessage(id, 'hi')).rejects.toThrow('boom');
    expect(service.getConversation(id).messages).toEqual([]);
  });

  it("sends the conversation's system prompt on every turn", async () => {
    create.mockResolvedValue(reply('ok'));
    const id = service.startConversation('You are a pirate.');

    await service.sendMessage(id, 'one');
    await service.sendMessage(id, 'two');

    for (const [params] of create.mock.calls) {
      expect(params.system).toBe('You are a pirate.');
    }
  });

  it('falls back to CLAUDE_SYSTEM_PROMPT', async () => {
    service = new ClaudeService(
      new ConfigService({
        ANTHROPIC_API_KEY: 'test',
        CLAUDE_SYSTEM_PROMPT: 'Be brief.',
      }),
    );
    (service as any).client = { beta: { messages: { create } } };
    create.mockResolvedValue(reply('ok'));

    await service.sendMessage(service.startConversation(), 'hi');

    expect(create.mock.calls[0][0].system).toBe('Be brief.');
  });

  it('rejects an unknown conversation', async () => {
    await expect(service.sendMessage('nope', 'hi')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

/** A stand-in for the SDK's MessageStream: iterable events plus finalMessage(). */
function fakeStream(
  chunks: string[],
  {
    stop_reason = 'end_turn',
    failAfter,
  }: { stop_reason?: string; failAfter?: number } = {},
) {
  const abort = vi.fn();
  return {
    abort,
    finalMessage: async () => ({ stop_reason, content: [] }),
    async *[Symbol.asyncIterator]() {
      for (const [i, text] of chunks.entries()) {
        if (i === failAfter) throw new Error('connection lost');
        yield {
          type: 'content_block_delta',
          delta: { type: 'text_delta', text },
        };
      }
    },
  };
}

async function collect(gen: AsyncGenerator<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const chunk of gen) out.push(chunk);
  return out;
}

describe('ClaudeService streaming', () => {
  let service: ClaudeService;
  let stream: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    service = new ClaudeService(
      new ConfigService({ ANTHROPIC_API_KEY: 'test' }),
    );
    stream = vi.fn();
    (service as any).client = { beta: { messages: { stream } } };
  });

  it('yields text deltas and records the full answer', async () => {
    stream.mockReturnValue(fakeStream(['Hel', 'lo']));
    const id = service.startConversation();

    expect(await collect(service.sendMessageStream(id, 'hi'))).toEqual([
      'Hel',
      'lo',
    ]);
    expect(service.getConversation(id).messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Hello' },
    ]);
  });

  it('aborts the API stream and drops the turn when the reader stops early', async () => {
    const fake = fakeStream(['a', 'b', 'c']);
    stream.mockReturnValue(fake);
    const id = service.startConversation();

    const gen = service.sendMessageStream(id, 'hi');
    await gen.next();
    await gen.return(undefined);

    expect(fake.abort).toHaveBeenCalled();
    expect(service.getConversation(id).messages).toEqual([]);
  });

  it('drops the turn when the stream fails', async () => {
    stream.mockReturnValue(fakeStream(['a', 'b'], { failAfter: 1 }));
    const id = service.startConversation();

    await expect(collect(service.sendMessageStream(id, 'hi'))).rejects.toThrow(
      'connection lost',
    );
    expect(service.getConversation(id).messages).toEqual([]);
  });

  it('throws on a refusal and does not record it', async () => {
    stream.mockReturnValue(fakeStream(['x'], { stop_reason: 'refusal' }));
    const id = service.startConversation();

    await expect(collect(service.sendMessageStream(id, 'hi'))).rejects.toThrow(
      'Claude declined',
    );
    expect(service.getConversation(id).messages).toEqual([]);
  });
});

describe('ClaudeService tools', () => {
  let service: ClaudeService;
  let create: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    service = new ClaudeService(
      new ConfigService({ ANTHROPIC_API_KEY: 'test' }),
    );
    create = vi.fn();
    (service as any).client = { beta: { messages: { create } } };
  });

  const schema = {
    name: 'get_current_datetime',
    description: 'Returns the current date and time.',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  };

  it('passes the tools and returns every content block', async () => {
    const content = [
      { type: 'text', text: 'Let me check the time.' },
      {
        type: 'tool_use',
        id: 'toolu_1',
        name: 'get_current_datetime',
        input: { date_format: '%H:%M:%S' },
      },
    ];
    create.mockResolvedValueOnce({ stop_reason: 'tool_use', content });

    const messages = [{ role: 'user' as const, content: 'What time is it?' }];
    const result = await service.createMessage(messages, [schema]);

    expect(create.mock.calls[0][0].tools).toEqual([schema]);
    expect(result).toEqual({ content, stop_reason: 'tool_use' });
  });

  it('adds the text editor tool after ours when asked', async () => {
    create.mockResolvedValueOnce(reply('Hi'));
    await service.createMessage([{ role: 'user', content: 'Hi' }], [schema], undefined, { textEditor: true });
    expect(create.mock.calls[0][0].tools).toEqual([
      schema,
      { type: 'text_editor_20250728', name: 'str_replace_based_edit_tool' },
    ]);
  });

  it('sends only the text editor when it is the only tool', async () => {
    create.mockResolvedValueOnce(reply('Hi'));
    await service.createMessage([{ role: 'user', content: 'Hi' }], [], undefined, { textEditor: true });
    expect(create.mock.calls[0][0].tools).toEqual([
      { type: 'text_editor_20250728', name: 'str_replace_based_edit_tool' },
    ]);
  });

  it('adds the web search tool with its options', async () => {
    create.mockResolvedValueOnce(reply('Hi'));
    await service.createMessage([{ role: 'user', content: 'Hi' }], [], undefined, {
      webSearch: { max_uses: 5, allowed_domains: ['nih.gov'] },
    });
    expect(create.mock.calls[0][0].tools).toEqual([
      { type: 'web_search_20250305', name: 'web_search', max_uses: 5, allowed_domains: ['nih.gov'] },
    ]);
  });

  it('leaves tools out of the request when there are none', async () => {
    create.mockResolvedValueOnce(reply('Hi'));
    await service.createMessage([{ role: 'user', content: 'Hi' }], []);
    expect(create.mock.calls[0][0].tools).toBeUndefined();
  });

  it('turns on extended thinking with max_tokens 1,000 above the budget', async () => {
    create.mockResolvedValueOnce(reply('Hi'));
    await service.createMessage([{ role: 'user', content: 'Hi' }], [], undefined, {}, { budget_tokens: 2048 });
    expect(create.mock.calls[0][0]).toMatchObject({
      thinking: { type: 'enabled', budget_tokens: 2048 },
      max_tokens: 3048,
    });
  });

  it('returns the usage with the reply', async () => {
    create.mockResolvedValueOnce({ ...reply('A cat.'), usage: { input_tokens: 1550, output_tokens: 4 } });
    const result = await service.createMessage([{ role: 'user', content: 'Hi' }], []);
    expect(result.usage).toEqual({ input_tokens: 1550, output_tokens: 4, thinking_tokens: undefined });
  });

  it('puts cache breakpoints on the last tool and the system prompt', async () => {
    create.mockResolvedValueOnce(reply('Hi'));
    const other = { ...schema, name: 'set_reminder' };
    const tools = [other, schema];
    await service.createMessage([{ role: 'user', content: 'Hi' }], tools, 'Long prompt', {}, undefined, {
      tools: true,
      system: true,
    });
    const params = create.mock.calls[0][0];
    expect(params.tools).toEqual([other, { ...schema, cache_control: { type: 'ephemeral' } }]);
    expect(params.system).toEqual([
      { type: 'text', text: 'Long prompt', cache_control: { type: 'ephemeral' } },
    ]);
    // The caller's tool definitions are not changed.
    expect(tools[1]).toEqual(schema);
  });

  it('returns the cache writes and reads with the usage', async () => {
    create.mockResolvedValueOnce({
      ...reply('Hi'),
      usage: { input_tokens: 12, output_tokens: 4, cache_creation_input_tokens: 0, cache_read_input_tokens: 5000 },
    });
    const result = await service.createMessage([{ role: 'user', content: 'Hi' }], [], 'Long prompt', {}, undefined, {
      system: true,
    });
    expect(result.usage).toEqual({
      input_tokens: 12,
      output_tokens: 4,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 5000,
    });
  });

  it('adds code execution with room for its output, and returns the container', async () => {
    create.mockResolvedValueOnce({
      ...reply('Churn is driven by support calls.'),
      container: { id: 'container_1', expires_at: '2026-12-16T13:00:00Z', skills: null },
    });
    const result = await service.createMessage([{ role: 'user', content: 'Analyze' }], [], undefined, {
      codeExecution: {},
    });
    const params = create.mock.calls[0][0];
    expect(params.tools).toEqual([{ type: 'code_execution_20250825', name: 'code_execution' }]);
    expect(params.max_tokens).toBe(8000);
    expect(params.container).toBeUndefined();
    expect(result.container).toEqual({ id: 'container_1', expires_at: '2026-12-16T13:00:00Z' });
  });

  it('reuses a container to resume after a pause', async () => {
    create.mockResolvedValueOnce(reply('Done.'));
    await service.createMessage([{ role: 'user', content: 'Analyze' }], [], undefined, {
      codeExecution: { container: 'container_1' },
    });
    expect(create.mock.calls[0][0].container).toBe('container_1');
  });

  it('leaves thinking out when it is not asked for', async () => {
    create.mockResolvedValueOnce(reply('Hi'));
    await service.createMessage([{ role: 'user', content: 'Hi' }], []);
    expect(create.mock.calls[0][0].thinking).toBeUndefined();
    expect(create.mock.calls[0][0].max_tokens).toBe(1000);
  });
});

/**
 * A stand-in for a stream whose reply calls a tool: the tool input arrives
 * in `chunks`, and `currentMessage` holds the input parsed so far, as the
 * SDK's snapshot does. `error` is thrown at the end, as the SDK throws on
 * tool input it can't parse when the block stops.
 */
function fakeToolStream(chunks: string[], error?: Error) {
  const abort = vi.fn();
  let json = '';
  const input = { id: 'toolu_1', type: 'tool_use', name: 'save_article', input: {} };
  return {
    abort,
    get currentMessage() {
      return { content: [{ type: 'text', text: 'Saving.' }, input] };
    },
    finalMessage: async () => ({
      stop_reason: 'tool_use',
      content: [{ type: 'text', text: 'Saving.' }, { ...input, input: JSON.parse(json) }],
    }),
    async *[Symbol.asyncIterator]() {
      yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } };
      yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Saving.' } };
      yield { type: 'content_block_stop', index: 0 };
      yield { type: 'content_block_start', index: 1, content_block: { ...input } };
      for (const chunk of chunks) {
        json += chunk;
        try {
          input.input = JSON.parse(json);
        } catch {
          // A partial snapshot keeps the last complete value in this fake.
        }
        yield { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: chunk } };
      }
      if (error) throw error;
      yield { type: 'content_block_stop', index: 1 };
    },
  };
}

async function collectEvents(gen: AsyncGenerator<ToolStreamEvent>) {
  const out: ToolStreamEvent[] = [];
  for await (const event of gen) out.push(event);
  return out;
}

describe('ClaudeService tool streaming', () => {
  let service: ClaudeService;
  let stream: ReturnType<typeof vi.fn>;
  const schema = {
    name: 'save_article',
    description: 'Saves an article.',
    input_schema: { type: 'object' as const, properties: {}, required: [] },
  };
  const messages = [{ role: 'user' as const, content: 'Write and save it' }];

  beforeEach(() => {
    service = new ClaudeService(new ConfigService({ ANTHROPIC_API_KEY: 'test' }));
    stream = vi.fn();
    (service as any).client = { beta: { messages: { stream } } };
  });

  it('streams text, tool input chunks with snapshots, then the whole reply', async () => {
    stream.mockReturnValue(fakeToolStream(['{"abstract": "Q', 'uantum"}']));

    const events = await collectEvents(service.createMessageStream(messages, [schema], false));
    const shapes = events.map(({ t, ...rest }) => {
      expect(typeof t).toBe('number');
      return rest;
    });

    expect(shapes).toEqual([
      { type: 'block_start', index: 0, block: 'text' },
      { type: 'text', index: 0, text: 'Saving.' },
      { type: 'block_stop', index: 0 },
      { type: 'block_start', index: 1, block: 'tool_use', id: 'toolu_1', name: 'save_article' },
      { type: 'input_json', index: 1, partial_json: '{"abstract": "Q', snapshot: {} },
      { type: 'input_json', index: 1, partial_json: 'uantum"}', snapshot: { abstract: 'Quantum' } },
      { type: 'block_stop', index: 1 },
      {
        type: 'done',
        stop_reason: 'tool_use',
        content: [
          { type: 'text', text: 'Saving.' },
          { id: 'toolu_1', type: 'tool_use', name: 'save_article', input: { abstract: 'Quantum' } },
        ],
      },
    ]);
  });

  it('sets eager_input_streaming on every tool only when eager', async () => {
    stream.mockReturnValue(fakeToolStream(['{}']));
    await collectEvents(service.createMessageStream(messages, [schema], false));
    expect(stream.mock.calls[0][0].tools).toEqual([schema]);

    stream.mockReturnValue(fakeToolStream(['{}']));
    await collectEvents(service.createMessageStream(messages, [schema], true));
    expect(stream.mock.calls[1][0].tools).toEqual([{ ...schema, eager_input_streaming: true }]);
  });

  it('turns the SDK error for unparseable tool input into an invalid_json event', async () => {
    const fake = fakeToolStream(
      ['{"word_count": undefined'],
      new Anthropic.AnthropicError('Unable to parse tool parameter JSON from model.'),
    );
    stream.mockReturnValue(fake);

    const events = await collectEvents(service.createMessageStream(messages, [schema], true));

    expect(events.at(-1)).toMatchObject({
      type: 'error',
      invalid_json: true,
      message: 'Unable to parse tool parameter JSON from model.',
    });
    expect(events.some((e) => e.type === 'done')).toBe(false);
    expect(fake.abort).toHaveBeenCalled();
  });

  it('streams thinking, its signature and redacted thinking, then the usage', async () => {
    const content = [
      { type: 'thinking', thinking: 'Base case first.', signature: 'sig' },
      { type: 'redacted_thinking', data: 'ENCRYPTED' },
      { type: 'text', text: 'Recursion is...' },
    ];
    stream.mockReturnValue({
      abort: vi.fn(),
      finalMessage: async () => ({
        stop_reason: 'end_turn',
        content,
        usage: { input_tokens: 10, output_tokens: 300, output_tokens_details: { thinking_tokens: 250 } },
      }),
      async *[Symbol.asyncIterator]() {
        yield { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } };
        yield { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Base case first.' } };
        yield { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } };
        yield { type: 'content_block_stop', index: 0 };
        yield { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'ENCRYPTED' } };
        yield { type: 'content_block_stop', index: 1 };
      },
    });

    const events = await collectEvents(
      service.createMessageStream(messages, [], false, undefined, {}, { budget_tokens: 5000 }),
    );

    expect(stream.mock.calls[0][0]).toMatchObject({
      thinking: { type: 'enabled', budget_tokens: 5000 },
      max_tokens: 6000,
    });
    expect(events.map(({ t: _t, ...rest }) => rest)).toEqual([
      { type: 'block_start', index: 0, block: 'thinking' },
      { type: 'thinking', index: 0, thinking: 'Base case first.' },
      { type: 'signature', index: 0, signature: 'sig' },
      { type: 'block_stop', index: 0 },
      { type: 'block_start', index: 1, block: 'redacted_thinking', data: 'ENCRYPTED' },
      { type: 'block_stop', index: 1 },
      {
        type: 'done',
        stop_reason: 'end_turn',
        content,
        usage: { input_tokens: 10, output_tokens: 300, thinking_tokens: 250 },
      },
    ]);
  });

  it('keeps max_tokens at 4,000 for a small thinking budget, and leaves thinking out without one', async () => {
    stream.mockReturnValue(fakeToolStream(['{}']));
    await collectEvents(service.createMessageStream(messages, [schema], false, undefined, {}, { budget_tokens: 1024 }));
    expect(stream.mock.calls[0][0].max_tokens).toBe(4000);

    stream.mockReturnValue(fakeToolStream(['{}']));
    await collectEvents(service.createMessageStream(messages, [schema], false));
    expect(stream.mock.calls[1][0].thinking).toBeUndefined();
  });

  it('reports other failures as errors that are not about JSON', async () => {
    stream.mockReturnValue(fakeToolStream(['{}'], new Error('connection lost')));
    const events = await collectEvents(service.createMessageStream(messages, [schema], true));
    expect(events.at(-1)).toMatchObject({ type: 'error', invalid_json: false, message: 'connection lost' });
  });
});

describe('textEditorTool', () => {
  it('uses the older version for Claude 3 models', () => {
    expect(textEditorTool('claude-3-7-sonnet-latest')).toEqual({
      type: 'text_editor_20250124',
      name: 'str_replace_editor',
    });
  });

  it('uses text_editor_20250728 for later models', () => {
    expect(textEditorTool('claude-haiku-4-5')).toEqual({
      type: 'text_editor_20250728',
      name: 'str_replace_based_edit_tool',
    });
  });
});

describe('webSearchTool', () => {
  it('leaves out options that are not set', () => {
    expect(webSearchTool({ allowed_domains: [] })).toEqual({
      type: 'web_search_20250305',
      name: 'web_search',
    });
  });
});

describe('withCacheBreakpoints', () => {
  const tool = {
    name: 't',
    description: 'A tool.',
    input_schema: { type: 'object' as const, properties: {} },
  };

  it('changes nothing when no breakpoint is asked for', () => {
    expect(withCacheBreakpoints([tool], 'Prompt', [], {})).toEqual({ tools: [tool], system: 'Prompt', messages: [] });
  });

  it('sets a 1-hour TTL when asked', () => {
    const result = withCacheBreakpoints([tool], 'Prompt', [], { tools: true, system: true, ttl: '1h' });
    expect(result.tools[0]).toMatchObject({ cache_control: { type: 'ephemeral', ttl: '1h' } });
    expect(result.system).toEqual([
      { type: 'text', text: 'Prompt', cache_control: { type: 'ephemeral', ttl: '1h' } },
    ]);
  });

  it('skips the breakpoints when there are no tools or system prompt', () => {
    expect(withCacheBreakpoints([], undefined, [], { tools: true, system: true, messages: true })).toEqual({
      tools: [],
      system: undefined,
      messages: [],
    });
  });

  it('turns the last message into the long form, with the breakpoint on its last block', () => {
    const messages = [
      { role: 'user' as const, content: 'Summarize this' },
      { role: 'assistant' as const, content: 'A summary.' },
      { role: 'user' as const, content: 'Focus on bugs' },
    ];
    const result = withCacheBreakpoints([], undefined, messages, { messages: true });
    expect(result.messages).toEqual([
      messages[0],
      messages[1],
      { role: 'user', content: [{ type: 'text', text: 'Focus on bugs', cache_control: { type: 'ephemeral' } }] },
    ]);
    // The caller's messages are not changed.
    expect(messages[2].content).toBe('Focus on bugs');
  });

  it('puts the breakpoint on the last block of a message with several', () => {
    const image = { type: 'image' as const, source: { type: 'url' as const, url: 'https://example.com/a.png' } };
    const text = { type: 'text' as const, text: 'What is this?' };
    const result = withCacheBreakpoints([], undefined, [{ role: 'user', content: [image, text] }], {
      messages: true,
    });
    expect(result.messages[0].content).toEqual([image, { ...text, cache_control: { type: 'ephemeral' } }]);
  });
});

describe('ClaudeService files', () => {
  let service: ClaudeService;
  let files: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    service = new ClaudeService(new ConfigService({ ANTHROPIC_API_KEY: 'test' }));
    files = {
      upload: vi.fn(),
      list: vi.fn(),
      retrieveMetadata: vi.fn(),
      download: vi.fn(),
      delete: vi.fn(),
    };
    (service as any).client = { files };
  });

  it('uploads the bytes as a file with its name and type', async () => {
    files.upload.mockResolvedValueOnce({ id: 'file_1' });
    const metadata = await service.uploadFile('streaming.csv', 'text/csv', Buffer.from('a,b\n1,2\n'));
    expect(metadata).toEqual({ id: 'file_1' });
    const { file } = files.upload.mock.calls[0][0];
    expect(file.name).toBe('streaming.csv');
    expect(file.type).toBe('text/csv');
    expect(await file.text()).toBe('a,b\n1,2\n');
  });

  it('downloads a file with its metadata', async () => {
    files.retrieveMetadata.mockResolvedValueOnce({ id: 'file_2', filename: 'churn.png', mime_type: 'image/png' });
    files.download.mockResolvedValueOnce(new Response(new Uint8Array([137, 80, 78, 71])));
    const { metadata, body } = await service.downloadFile('file_2');
    expect(metadata.filename).toBe('churn.png');
    expect([...new Uint8Array(body)]).toEqual([137, 80, 78, 71]);
  });

  it('lists up to 100 files', async () => {
    files.list.mockResolvedValueOnce({ data: [{ id: 'file_1' }] });
    expect(await service.listFiles()).toEqual([{ id: 'file_1' }]);
    expect(files.list).toHaveBeenCalledWith({ limit: 100 });
  });
});

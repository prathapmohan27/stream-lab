import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeService } from './claude.service.js';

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

  it('leaves tools out of the request when there are none', async () => {
    create.mockResolvedValueOnce(reply('Hi'));
    await service.createMessage([{ role: 'user', content: 'Hi' }], []);
    expect(create.mock.calls[0][0].tools).toBeUndefined();
  });
});

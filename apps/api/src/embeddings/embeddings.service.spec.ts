import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmbeddingsService } from './embeddings.service.js';

// A plain stand-in: ConfigService would fall back to the real environment.
const service = (key?: string) =>
  new EmbeddingsService({ get: () => key } as unknown as ConfigService);

describe('EmbeddingsService', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the texts to Voyage and returns the embeddings in order', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { embedding: [0.3, 0.4], index: 1 },
            { embedding: [0.1, 0.2], index: 0 },
          ],
          model: 'voyage-3-large',
          usage: { total_tokens: 7 },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetch);

    const result = await service('key').embed(['a', 'b'], 'voyage-3-large', 'document');

    expect(result).toEqual({
      embeddings: [
        [0.1, 0.2],
        [0.3, 0.4],
      ],
      model: 'voyage-3-large',
      total_tokens: 7,
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.voyageai.com/v1/embeddings');
    expect(init.headers.Authorization).toBe('Bearer key');
    expect(JSON.parse(init.body)).toEqual({
      input: ['a', 'b'],
      model: 'voyage-3-large',
      input_type: 'document',
    });
  });

  it('defaults to voyage-3-large and a query, like the course', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: [], model: 'voyage-3-large', usage: { total_tokens: 0 } })),
    );
    vi.stubGlobal('fetch', fetch);
    await service('key').embed(['a']);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
      model: 'voyage-3-large',
      input_type: 'query',
    });
  });

  it("passes on Voyage's error message", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: 'Invalid model' }), { status: 400 })),
    );
    await expect(service('key').embed(['a'], 'nope')).rejects.toThrow(
      'Voyage AI answered 400: Invalid model',
    );
  });

  it('explains a missing key without calling Voyage', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(service().embed(['a'])).rejects.toThrow('VOYAGE_API_KEY is not set');
    expect(fetch).not.toHaveBeenCalled();
  });
});

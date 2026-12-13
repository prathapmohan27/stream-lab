import {
  BadGatewayException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Text embeddings from Voyage AI: Anthropic has no embedding model, and the
 * course uses Voyage. An embedding is a list of numbers that stands for what
 * a text means, so texts about the same thing get similar lists, whatever
 * words they use. That is what RAG's semantic search compares.
 */
const VOYAGE_URL = 'https://api.voyageai.com/v1/embeddings';

export const DEFAULT_EMBEDDING_MODEL = 'voyage-3-large';

/**
 * How the text will be used. Voyage adds a different prompt for each: a
 * "query" is a question to search with, a "document" is a chunk to search
 * in. null embeds the text as it is.
 */
export type InputType = 'query' | 'document' | null;

export interface EmbeddingsResult {
  /** One per text, in the same order. */
  embeddings: number[][];
  model: string;
  total_tokens: number;
}

interface VoyageResponse {
  data: { embedding: number[]; index: number }[];
  model: string;
  usage: { total_tokens: number };
}

@Injectable()
export class EmbeddingsService {
  private readonly apiKey?: string;

  constructor(config: ConfigService) {
    this.apiKey = config.get<string>('VOYAGE_API_KEY') || undefined;
  }

  /**
   * The course's generate_embedding, for several texts in one request:
   * Voyage's REST API, which its Python client wraps.
   */
  async embed(
    texts: string[],
    model = DEFAULT_EMBEDDING_MODEL,
    inputType: InputType = 'query',
  ): Promise<EmbeddingsResult> {
    if (!this.apiKey) {
      throw new ServiceUnavailableException(
        'VOYAGE_API_KEY is not set: add it to apps/api/.env (get one at https://dashboard.voyageai.com)',
      );
    }
    const response = await fetch(VOYAGE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ input: texts, model, input_type: inputType }),
    });
    if (!response.ok) {
      // Voyage explains errors in `detail`.
      const body = (await response.json().catch(() => null)) as { detail?: string } | null;
      throw new BadGatewayException(
        `Voyage AI answered ${response.status}: ${body?.detail ?? response.statusText}`,
      );
    }
    const body = (await response.json()) as VoyageResponse;
    return {
      embeddings: [...body.data].sort((a, b) => a.index - b.index).map((d) => d.embedding),
      model: body.model,
      total_tokens: body.usage.total_tokens,
    };
  }
}

import { BadRequestException, Body, Controller, HttpCode, Post } from '@nestjs/common';
import { EmbeddingsResult, EmbeddingsService, InputType } from './embeddings.service.js';

class EmbedDto {
  texts!: string[];
  model?: string;
  input_type?: InputType;
}

/** Voyage takes at most 1,000 texts per request. */
const MAX_TEXTS = 1000;

@Controller('embeddings')
export class EmbeddingsController {
  constructor(private readonly embeddings: EmbeddingsService) {}

  /** One embedding per text, in order. */
  @Post()
  @HttpCode(200)
  embed(@Body() body: EmbedDto): Promise<EmbeddingsResult> {
    const { texts, model, input_type } = body ?? {};
    if (
      !Array.isArray(texts) ||
      texts.length === 0 ||
      texts.length > MAX_TEXTS ||
      !texts.every((t) => typeof t === 'string' && t.trim() !== '')
    ) {
      throw new BadRequestException(`texts must be 1 to ${MAX_TEXTS} non-empty strings`);
    }
    if (model !== undefined && (typeof model !== 'string' || !model.trim())) {
      throw new BadRequestException('model must be a non-empty string');
    }
    if (input_type !== undefined && !['query', 'document', null].includes(input_type)) {
      throw new BadRequestException('input_type must be "query", "document" or null');
    }
    return this.embeddings.embed(texts, model, input_type);
  }
}

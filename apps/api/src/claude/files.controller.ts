import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import { ClaudeService } from './claude.service.js';

class UploadFileDto {
  filename!: string;
  /** Its MIME type, like text/csv. */
  media_type!: string;
  /** The file's bytes, base64-encoded: the backend takes JSON bodies up to 32 MB. */
  data!: string;
}

/**
 * The course's Files API: upload a file once and refer to it by id, instead
 * of sending its bytes in every message. The browser can't hold the API key,
 * so these routes pass each call on.
 */
@Controller('claude/files')
export class FilesController {
  constructor(private readonly claude: ClaudeService) {}

  @Post()
  async upload(@Body() body: UploadFileDto): Promise<Anthropic.FileMetadata> {
    for (const field of ['filename', 'media_type', 'data'] as const) {
      if (typeof body?.[field] !== 'string' || body[field] === '') {
        throw new BadRequestException(`${field} must be a non-empty string`);
      }
    }
    const data = Buffer.from(body.data, 'base64');
    if (data.length === 0) {
      throw new BadRequestException('data must be base64');
    }
    return apiErrors(() => this.claude.uploadFile(body.filename, body.media_type, data));
  }

  @Get()
  list(): Promise<Anthropic.FileMetadata[]> {
    return apiErrors(() => this.claude.listFiles());
  }

  @Get(':id')
  metadata(@Param('id') id: string): Promise<Anthropic.FileMetadata> {
    return apiErrors(() => this.claude.fileMetadata(id));
  }

  /** The file's bytes, with its MIME type and name, so a browser can show or save it. */
  @Get(':id/content')
  async content(@Param('id') id: string): Promise<Response> {
    const { metadata, body } = await apiErrors(() => this.claude.downloadFile(id));
    return new Response(body, {
      headers: {
        'content-type': metadata.mime_type || 'application/octet-stream',
        'content-disposition': `inline; filename="${metadata.filename.replace(/["\\\r\n]/g, '_')}"`,
      },
    });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string): Promise<void> {
    await apiErrors(() => this.claude.deleteFile(id));
  }
}

/** Passes on the API's 404 and 400 (an unknown file, one that can't be downloaded) as Nest's. */
async function apiErrors<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof Anthropic.NotFoundError) throw new NotFoundException(error.message);
    if (error instanceof Anthropic.BadRequestError) throw new BadRequestException(error.message);
    throw error;
  }
}

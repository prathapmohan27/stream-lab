import { Module } from '@nestjs/common';
import { ClaudeController } from './claude.controller.js';
import { ClaudeService } from './claude.service.js';
import { FilesController } from './files.controller.js';

@Module({
  controllers: [ClaudeController, FilesController],
  providers: [ClaudeService],
  exports: [ClaudeService],
})
export class ClaudeModule {}

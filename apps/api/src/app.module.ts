import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ClaudeModule } from './claude/claude.module.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), ClaudeModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}

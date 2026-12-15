import { NestFactory } from '@nestjs/core';
import { NodeAdapter, type NestNodeApplication } from '@nestjs/platform-node';
import { AppModule } from './app.module.js';

async function bootstrap() {
  const app = await NestFactory.create<NestNodeApplication>(
    AppModule,
    new NodeAdapter(),
  );
  // Images arrive base64-encoded in the JSON body, up to 10 MB each (the
  // API's limit), so the default of 100 kB is far too small.
  app.useBodyParser('json', { limit: '32mb' });
  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();

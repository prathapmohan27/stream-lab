import { provideHttpClient } from '@angular/common/http';
import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    // Uses the fetch backend by default in Angular 22, which reports the body
    // chunk by chunk (partialText): ClaudeApi uses that to stream Claude's reply.
    provideHttpClient(),
  ],
};

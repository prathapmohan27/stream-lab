import { provideHttpClient } from '@angular/common/http';
import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Uses the fetch backend by default in Angular 22, which reports the body
    // chunk by chunk (partialText): ClaudeApi uses that to stream Claude's reply.
    provideHttpClient(),
  ],
};

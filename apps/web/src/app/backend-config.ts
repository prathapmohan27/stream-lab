/**
 * Values the NestJS backend uses when it calls Claude
 * (see claude-nest/src/claude/claude.service.ts).
 * The backend doesn't send these to the browser, so they are copied here for
 * the request inspector. Keep them in step if you change the backend.
 */
export const BACKEND_MODEL = 'claude-haiku-4-5';
export const BACKEND_MAX_TOKENS = 1000;

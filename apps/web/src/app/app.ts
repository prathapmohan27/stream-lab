import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { PAGES, PagePath } from './app.routes';
import { Bm25Panel } from './panels/bm25-panel';
import { ChatPanel } from './panels/chat-panel';
import { ChunkingPanel } from './panels/chunking-panel';
import { CodeExecutionPanel } from './panels/code-execution-panel';
import { CitationsPanel } from './panels/citations-panel';
import { DatasetPanel } from './panels/dataset-panel';
import { EmbeddingsPanel } from './panels/embeddings-panel';
import { HowItWorks } from './panels/how-it-works';
import { ImagePanel } from './panels/image-panel';
import { PdfPanel } from './panels/pdf-panel';
import { PromptCachingPanel } from './panels/prompt-caching-panel';
import { PromptEngineeringPanel } from './panels/prompt-engineering-panel';
import { RetrieverPanel } from './panels/retriever-panel';
import { RagFlowPanel } from './panels/rag-flow-panel';
import { RequestInspector } from './panels/request-inspector';
import { StreamTimeline } from './panels/stream-timeline';
import { SystemPromptPanel } from './panels/system-prompt-panel';
import { TextEditorPanel } from './panels/text-editor-panel';
import { ThinkingPanel } from './panels/thinking-panel';
import { WebSearchPanel } from './panels/web-search-panel';
import { ToolFunctionsPanel } from './panels/tool-functions-panel';
import { ToolStreamingPanel } from './panels/tool-streaming-panel';

/**
 * Each route shows one page. Every page is rendered once and only hidden when
 * another is shown, so its state (a streaming reply, an eval run, a tool loop)
 * survives switching pages.
 */
@Component({
  selector: 'lab-root',
  imports: [
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
    Bm25Panel,
    ChatPanel,
    ChunkingPanel,
    CitationsPanel,
    CodeExecutionPanel,
    DatasetPanel,
    EmbeddingsPanel,
    HowItWorks,
    ImagePanel,
    PdfPanel,
    PromptCachingPanel,
    PromptEngineeringPanel,
    RagFlowPanel,
    RetrieverPanel,
    RequestInspector,
    StreamTimeline,
    SystemPromptPanel,
    TextEditorPanel,
    ThinkingPanel,
    WebSearchPanel,
    ToolFunctionsPanel,
    ToolStreamingPanel,
  ],
  template: `
    <header>
      <h1>Stream Lab</h1>
      <nav>
        @for (p of pages; track p.path) {
          <a [routerLink]="'/' + p.path" routerLinkActive="active">{{ p.label }}</a>
        }
      </nav>
    </header>
    <router-outlet />

    <main [hidden]="page() !== 'streaming'">
      <p class="hint wide">
        Browser → NestJS backend (<code>localhost:3000</code>) → Claude API, and the reply
        streaming back. Follow the numbers.
      </p>
      <lab-system-prompt-panel class="panel" />
      <lab-chat-panel class="panel" />
      <lab-request-inspector class="panel" />
      <lab-stream-timeline class="panel" />
      <lab-how-it-works class="panel wide" />
    </main>
    <main [hidden]="page() !== 'evals'">
      <lab-dataset-panel class="panel wide" />
    </main>
    <main [hidden]="page() !== 'prompts'">
      <lab-prompt-engineering-panel class="panel wide" />
    </main>
    <main [hidden]="page() !== 'tools'">
      <lab-tool-functions-panel class="panel wide" />
      <lab-tool-streaming-panel class="panel wide" />
      <lab-text-editor-panel class="panel wide" />
      <lab-web-search-panel class="panel wide" />
    </main>
    <main [hidden]="page() !== 'rag'">
      <lab-chunking-panel class="panel wide" />
      <lab-embeddings-panel class="panel wide" />
      <lab-rag-flow-panel class="panel wide" />
      <lab-bm25-panel class="panel wide" />
      <lab-retriever-panel class="panel wide" />
    </main>
    <main [hidden]="page() !== 'features'">
      <lab-thinking-panel class="panel wide" />
      <lab-image-panel class="panel wide" />
      <lab-pdf-panel class="panel wide" />
      <lab-citations-panel class="panel wide" />
      <lab-prompt-caching-panel class="panel wide" />
      <lab-code-execution-panel class="panel wide" />
    </main>
  `,
  styles: `
    header {
      position: sticky; top: 0; z-index: 1;
      display: flex; align-items: center; gap: 24px; flex-wrap: wrap;
      padding: 10px 20px; background: var(--panel); border-bottom: 1px solid var(--border);
    }
    nav { display: flex; gap: 4px; flex-wrap: wrap; }
    nav a {
      padding: 6px 12px; border-radius: 6px; color: var(--muted); text-decoration: none;
    }
    nav a:hover { background: var(--assistant-bg); }
    nav a.active { background: var(--accent); color: white; }
    main { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 16px; padding: 16px 20px; }
    main[hidden] { display: none; }
    .wide { grid-column: 1 / -1; }
    .hint.wide { margin: 0; }
  `,
})
export class App {
  private readonly router = inject(Router);
  protected readonly pages = PAGES;

  /** The page the URL names (the router has already redirected unknown URLs). */
  protected readonly page = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => this.pageOf(this.router.url)),
    ),
    { initialValue: this.pageOf(this.router.url) },
  );

  private pageOf(url: string): PagePath {
    const path = url.split(/[?#]/)[0].replace(/^\//, '');
    return PAGES.find((p) => p.path === path)?.path ?? 'streaming';
  }
}

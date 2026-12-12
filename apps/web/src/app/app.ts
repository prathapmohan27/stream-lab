import { Component } from '@angular/core';
import { ChatPanel } from './panels/chat-panel';
import { DatasetPanel } from './panels/dataset-panel';
import { HowItWorks } from './panels/how-it-works';
import { PromptEngineeringPanel } from './panels/prompt-engineering-panel';
import { RequestInspector } from './panels/request-inspector';
import { StreamTimeline } from './panels/stream-timeline';
import { SystemPromptPanel } from './panels/system-prompt-panel';
import { ToolFunctionsPanel } from './panels/tool-functions-panel';

@Component({
  selector: 'lab-root',
  imports: [ChatPanel, DatasetPanel, HowItWorks, PromptEngineeringPanel, RequestInspector, StreamTimeline, SystemPromptPanel, ToolFunctionsPanel],
  template: `
    <header>
      <h1>Stream Lab</h1>
      <p class="hint">
        Browser → NestJS backend (<code>localhost:3000</code>) → Claude API, and the reply
        streaming back. Follow the numbers.
      </p>
    </header>
    <main>
      <lab-system-prompt-panel class="panel" />
      <lab-chat-panel class="panel" />
      <lab-request-inspector class="panel" />
      <lab-stream-timeline class="panel" />
      <lab-dataset-panel class="panel wide" />
      <lab-prompt-engineering-panel class="panel wide" />
      <lab-tool-functions-panel class="panel wide" />
      <lab-how-it-works class="panel wide" />
    </main>
  `,
  styles: `
    header { padding: 16px 20px 0; }
    main { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 16px; padding: 16px 20px; }
    .wide { grid-column: 1 / -1; }
  `,
})
export class App {}

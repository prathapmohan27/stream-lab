import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe, JsonPipe } from '@angular/common';
import { ApiMessage, ClaudeApi, ContentBlock, FileMetadata, Usage } from '../claude-api';
import { STREAMING_CSV_NAME, streamingCsv, streamingCsvFile } from '../streaming-data';

/** The course's prompt for streaming.csv. */
const PROMPT =
  'Run a detailed analysis to determine major drivers of churn. ' +
  'Your final output should include at least one detailed plot summarizing your findings.';

/** How many times to resume after pause_turn before giving up. */
const MAX_CONTINUATIONS = 5;

/**
 * The course's "Code execution and the Files API" lesson. The Files API
 * uploads a file once and returns an id. The code execution tool runs Claude's
 * Python and shell commands in a sandboxed container with no network access,
 * so the file goes in as a container_upload block with that id, and what the
 * code makes, like a plot, comes back as file ids to download.
 */
@Component({
  selector: 'lab-code-execution-panel',
  imports: [DatePipe, DecimalPipe, JsonPipe],
  template: `
    <h2>Code execution and the Files API</h2>
    <p class="hint">
      The <strong>Files API</strong> uploads a file once, in its own request, and returns its metadata
      with an <code>id</code>. Later messages refer to the file by that id instead of carrying its bytes
      as base64, which helps when a file is large or used again and again. The
      <strong>code execution</strong> tool (<code>&#123; type: "code_execution_20250825", name:
      "code_execution" &#125;</code>) is a server tool: you don't implement it. Claude writes Python and
      shell commands and runs them in an isolated container on Anthropic's servers, as many times as
      it needs, then reads the results and writes its answer.
    </p>
    <p class="hint">
      The container has no network access, so files go in and out through the Files API: a
      <code>&#123; type: "container_upload", file_id &#125;</code> block in the message copies a file into
      the container, and a file the code saves, like a plot, comes back in a
      <code>bash_code_execution_output</code> block with a <code>file_id</code> to download.
    </p>

    <h3>1. Upload the data</h3>
    <div class="row">
      <label><input type="radio" name="source" [checked]="!picked()" (change)="picked.set(null)" [disabled]="busy()" />
        {{ sampleName }} (500 users, generated)
        <a [href]="sampleUrl" [download]="sampleName">view</a></label>
      <label><input type="radio" name="source" [checked]="!!picked()" (change)="fileInput.click()" [disabled]="busy()" />
        Your own file{{ picked() ? ': ' + picked()!.name : '' }}</label>
      <input #fileInput type="file" hidden accept=".csv,.json,.xlsx,.xls,.xml,.txt,.md,.png,.jpg,.jpeg,.gif,.webp"
             (change)="pick($any($event.target).files?.[0])" />
      <button (click)="upload()" [disabled]="busy()">Upload</button>
    </div>
    @if (uploaded(); as f) {
      <div class="file">
        Uploaded <strong>{{ f.filename }}</strong>: <code>{{ f.id }}</code> · {{ f.size_bytes | number }} bytes ·
        {{ f.mime_type }}
        <details><summary class="hint">The file's metadata, as the API returned it</summary><pre>{{ f | json }}</pre></details>
      </div>
    }

    <h3>2. Ask Claude to analyze it</h3>
    <div class="row">
      <textarea rows="3" [value]="prompt()" (input)="prompt.set($any($event.target).value)"></textarea>
    </div>
    <div class="row">
      <button (click)="run()" [disabled]="busy() || !uploaded() || !prompt().trim()">Run the analysis</button>
      @if (busy()) {
        <span class="hint">{{ status() }}</span>
      } @else if (!uploaded()) {
        <span class="hint">Upload a file first.</span>
      }
    </div>
    <details>
      <summary class="hint">The message sent</summary>
      <pre>{{ firstMessage() | json }}</pre>
    </details>
    @if (error(); as e) { <div class="notice error">{{ e }}</div> }

    @if (blocks().length) {
      <h3>What Claude did</h3>
      <p class="stats">
        {{ codeRuns() }} code run{{ codeRuns() === 1 ? '' : 's' }} · {{ requests() }}
        request{{ requests() === 1 ? '' : 's' }}{{ requests() > 1 ? ' (resumed after pause_turn)' : '' }}
        @if (usage(); as u) { · {{ u.input_tokens | number }} input tokens · {{ u.output_tokens | number }} out }
        @if (container(); as c) { · container <code>{{ c.id }}</code>, expires {{ c.expires_at | date: 'short' }} }
      </p>
      @for (block of blocks(); track $index) {
        @switch (block.type) {
          @case ('text') {
            <p class="text">{{ block.text }}</p>
          }
          @case ('server_tool_use') {
            <div class="step">
              <div class="label">{{ block.name }}@if (input(block, 'command'); as c) { · {{ isBash(block) ? 'command' : c }} }
                @if (input(block, 'path'); as p) { · <code>{{ p }}</code> }</div>
              @if (isBash(block)) {
                <pre class="code">{{ input(block, 'command') }}</pre>
              } @else if (input(block, 'file_text'); as text) {
                <pre class="code">{{ text }}</pre>
              } @else if (input(block, 'new_str'); as text) {
                <pre class="code">{{ text }}</pre>
              }
            </div>
          }
          @case ('bash_code_execution_tool_result') {
            <div class="result">
              @if (block.content.type === 'bash_code_execution_result') {
                <div class="label">exit code {{ block.content.return_code }}</div>
                @if (block.content.stdout) { <pre>{{ block.content.stdout }}</pre> }
                @if (block.content.stderr) { <pre class="stderr">{{ block.content.stderr }}</pre> }
                @for (out of block.content.content; track out.file_id) {
                  <div class="output">
                    @if (files()[out.file_id]; as meta) {
                      @if (meta.mime_type.startsWith('image/')) {
                        <img [src]="contentUrl(out.file_id)" [alt]="meta.filename" />
                      }
                      <a [href]="contentUrl(out.file_id)" [download]="meta.filename">Download {{ meta.filename }}</a>
                      ({{ meta.size_bytes | number }} bytes, <code>{{ out.file_id }}</code>)
                    } @else {
                      <code>{{ out.file_id }}</code> (loading its metadata…)
                    }
                  </div>
                }
              } @else {
                <div class="notice error">{{ block.content.error_code }} {{ block.content.error_message ?? '' }}</div>
              }
            </div>
          }
          @case ('text_editor_code_execution_tool_result') {
            <div class="result">
              @if (block.content.type === 'text_editor_code_execution_view_result') {
                <details><summary class="label">viewed the file</summary><pre>{{ block.content.content }}</pre></details>
              } @else if (block.content.type === 'text_editor_code_execution_create_result') {
                <div class="label">{{ block.content.is_file_update ? 'updated' : 'created' }} the file</div>
              } @else if (block.content.type === 'text_editor_code_execution_str_replace_result') {
                <div class="label">edited the file</div>
              } @else {
                <div class="notice error">{{ $any(block.content).error_code }}</div>
              }
            </div>
          }
        }
      }
      <details>
        <summary class="hint">The replies' content blocks, as the API sent them</summary>
        <pre>{{ blocks() | json }}</pre>
      </details>
    }

    <h3>Files in your organization</h3>
    <p class="hint">
      Uploaded files and the files code execution makes stay until they are deleted. Only files a tool
      made can be downloaded; an uploaded file can't be fetched back.
    </p>
    <div class="row">
      <button class="secondary" (click)="refresh()" [disabled]="listing()">Refresh</button>
    </div>
    @if (fileList().length) {
      <table>
        <thead><tr><th>Name</th><th>Id</th><th>Size</th><th>Created</th><th></th></tr></thead>
        <tbody>
          @for (f of fileList(); track f.id) {
            <tr>
              <td>
                @if (f.downloadable) {
                  <a [href]="contentUrl(f.id)" [download]="f.filename">{{ f.filename }}</a>
                } @else {
                  {{ f.filename }}
                }
              </td>
              <td><code>{{ f.id }}</code></td>
              <td>{{ f.size_bytes | number }} B</td>
              <td>{{ f.created_at | date: 'short' }}</td>
              <td><button class="secondary" (click)="remove(f)" [disabled]="listing()">Delete</button></td>
            </tr>
          }
        </tbody>
      </table>
    } @else if (listed()) {
      <p class="hint">No files.</p>
    }
  `,
  styles: `
    textarea { flex: 1; font: inherit; }
    .file { margin: 6px 0; font-size: 13px; }
    .stats { color: var(--muted); font-size: 12px; }
    .text { white-space: pre-wrap; line-height: 1.5; }
    .step, .result { border-left: 3px solid var(--border); padding: 2px 10px; margin: 6px 0; }
    .step { border-left-color: #7c3aed; }
    .result { border-left-color: #059669; }
    .label { font-size: 12px; color: var(--muted); }
    pre { max-height: 300px; overflow: auto; font-size: 12px; background: var(--assistant-bg); padding: 8px; border-radius: 6px; white-space: pre-wrap; }
    pre.code { background: #1f2937; color: #e5e7eb; }
    pre.stderr { color: #b91c1c; }
    .output { margin: 6px 0; font-size: 13px; }
    .output img { display: block; max-width: 100%; border: 1px solid var(--border); border-radius: 6px; margin-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--border); }
  `,
})
export class CodeExecutionPanel {
  private readonly api = inject(ClaudeApi);
  protected readonly sampleName = STREAMING_CSV_NAME;
  protected readonly sampleUrl = URL.createObjectURL(new Blob([streamingCsv()], { type: 'text/csv' }));
  protected readonly picked = signal<File | null>(null);
  protected readonly uploaded = signal<FileMetadata | null>(null);
  protected readonly prompt = signal(PROMPT);
  protected readonly busy = signal(false);
  protected readonly status = signal('');
  protected readonly error = signal('');
  /** Every block of Claude's replies, across the requests of one run. */
  protected readonly blocks = signal<ContentBlock[]>([]);
  protected readonly requests = signal(0);
  protected readonly usage = signal<Usage | undefined>(undefined);
  protected readonly container = signal<{ id: string; expires_at: string } | undefined>(undefined);
  /** Metadata of the files the code made, by id. */
  protected readonly files = signal<Record<string, FileMetadata>>({});
  protected readonly fileList = signal<FileMetadata[]>([]);
  protected readonly listing = signal(false);
  protected readonly listed = signal(false);

  protected readonly codeRuns = computed(
    () => this.blocks().filter((b) => b.type === 'bash_code_execution_tool_result').length,
  );

  protected readonly firstMessage = computed<ApiMessage>(() => ({
    role: 'user',
    content: [
      { type: 'text', text: this.prompt() },
      { type: 'container_upload', file_id: this.uploaded()?.id ?? '<the id upload returns>' },
    ],
  }));

  protected contentUrl(id: string): string {
    return this.api.fileContentUrl(id);
  }

  protected isBash(block: ContentBlock): boolean {
    return block.type === 'server_tool_use' && block.name === 'bash_code_execution';
  }

  /** A string field of a server_tool_use block's input. */
  protected input(block: ContentBlock, key: string): string | undefined {
    if (block.type !== 'server_tool_use') return undefined;
    const value = block.input[key];
    return typeof value === 'string' && value ? value : undefined;
  }

  protected pick(file: File | undefined): void {
    this.picked.set(file ?? null);
  }

  protected async upload(): Promise<void> {
    this.busy.set(true);
    this.status.set('Uploading…');
    this.error.set('');
    try {
      this.uploaded.set(await this.api.uploadFile(this.picked() ?? streamingCsvFile()));
      void this.refresh();
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.busy.set(false);
  }

  /**
   * Sends the prompt with the file, then, while Claude pauses a long turn
   * (pause_turn), sends the conversation back as it is, in the same
   * container, so it carries on where it stopped.
   */
  protected async run(): Promise<void> {
    const file = this.uploaded();
    if (!file || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.blocks.set([]);
    this.requests.set(0);
    this.usage.set(undefined);
    this.container.set(undefined);
    const messages: ApiMessage[] = [this.firstMessage()];
    try {
      for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
        this.status.set(i ? `Claude paused a long turn; resuming (${i})…` : 'Claude is writing and running code…');
        const response = await this.api.createMessage(messages, [], undefined, {
          codeExecution: { container: this.container()?.id },
        });
        this.requests.update((n) => n + 1);
        this.blocks.update((blocks) => [...blocks, ...response.content]);
        this.usage.update((total) => addUsage(total, response.usage));
        if (response.container) this.container.set(response.container);
        void this.loadOutputs(response.content);
        if (response.stop_reason !== 'pause_turn') break;
        messages.push({ role: 'assistant', content: response.content });
        if (i === MAX_CONTINUATIONS) this.error.set(`Stopped after ${MAX_CONTINUATIONS} resumptions.`);
      }
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.busy.set(false);
    void this.refresh();
  }

  protected async refresh(): Promise<void> {
    this.listing.set(true);
    try {
      this.fileList.set(await this.api.listFiles());
      this.listed.set(true);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.listing.set(false);
  }

  protected async remove(file: FileMetadata): Promise<void> {
    this.listing.set(true);
    try {
      await this.api.deleteFile(file.id);
      if (this.uploaded()?.id === file.id) this.uploaded.set(null);
    } catch (error) {
      this.error.set(error instanceof Error ? error.message : String(error));
    }
    this.listing.set(false);
    void this.refresh();
  }

  /** Fetches the metadata of each file the code made, to name it and show images. */
  private async loadOutputs(content: ContentBlock[]): Promise<void> {
    const ids = content.flatMap((b) =>
      b.type === 'bash_code_execution_tool_result' && b.content.type === 'bash_code_execution_result'
        ? b.content.content.map((out) => out.file_id)
        : [],
    );
    for (const id of ids) {
      try {
        const meta = await this.api.fileMetadata(id);
        this.files.update((files) => ({ ...files, [id]: meta }));
      } catch {
        // Leave it as a bare id.
      }
    }
  }
}

function addUsage(total: Usage | undefined, usage: Usage | undefined): Usage | undefined {
  if (!usage) return total;
  if (!total) return usage;
  return {
    input_tokens: total.input_tokens + usage.input_tokens,
    output_tokens: total.output_tokens + usage.output_tokens,
  };
}

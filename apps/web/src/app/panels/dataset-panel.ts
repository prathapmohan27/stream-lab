import { Component, computed, inject, signal } from '@angular/core';
import { ChatMessage, ClaudeApi, StreamEnd } from '../claude-api';

const DATASET_PROMPT = `Generate an evaluation dataset for a prompt evaluation. The dataset will be used to evaluate prompts that generate js, JSON, or Regex specifically for AWS-related tasks. Generate an array of JSON objects, each representing task that requires js, JSON, or a Regex to complete.

Example output:
\`\`\`json
[
  {
    "task": "Description of task",
  },
  ...additional
]
\`\`\`

* Focus on tasks that can be solved by writing a single js function, a single JSON object, or a single regex
* Focus on tasks that do not require writing much code

Please generate 3 objects.`;

/** The reply starts inside a ```json block... */
const PREFILL = '```json';
/** ...and Claude stops when it writes the closing fence, so the reply is bare JSON. */
const STOP_SEQUENCES = ['```'];

/** One item of the dataset. */
export interface TestCase {
  task: string;
}

/** What run_test_case returns for one test case. */
export interface EvalResult {
  output: string;
  test_case: TestCase;
  score: number;
}

/**
 * Generates an evaluation dataset: the prompt as the user message, an
 * assistant prefill of ```json, and the stop sequence ``` so the reply can be
 * parsed with JSON.parse.
 */
@Component({
  selector: 'lab-dataset-panel',
  template: `
    <h2>Generate an eval dataset</h2>
    <p class="hint">
      Sends the prompt below as the user message, then an assistant message
      <code>{{ prefill }}</code> (a <em>prefill</em>: Claude continues from it),
      with <code>stop_sequences: {{ stopLabel }}</code
      >. Claude writes only the JSON and stops at the closing fence, which is
      not included in the reply.
    </p>
    <textarea
      rows="10"
      [value]="prompt()"
      (input)="prompt.set($any($event.target).value)"
    ></textarea>
    <div class="row">
      <button type="button" [disabled]="running()" (click)="generate()">
        Generate dataset
      </button>
      <button
        type="button"
        class="secondary"
        [disabled]="!running()"
        (click)="abort?.abort()"
      >
        Stop
      </button>
      <span class="badge">{{ status() }}</span>
    </div>

    <h3>Raw reply</h3>
    <pre class="raw">{{ raw() }}</pre>

    @if (parsed().error; as error) {
      <p class="error">JSON.parse failed: {{ error }}</p>
    } @else if (parsed().tasks; as tasks) {
      <h3>Parsed: {{ tasks.length }} tasks</h3>
      <ol>
        @for (item of tasks; track $index) {
          <li>{{ item.task }}</li>
        }
      </ol>

      <h3>Run the eval</h3>
      <p class="hint">
        <code>runEval</code> sends each task through <code>runPrompt</code> (the
        task wrapped in "Please solve the following task:"), one after another.
        Grading is a TODO: every result scores 10 for now.
      </p>
      <div class="row">
        <button
          type="button"
          [disabled]="running() || evalRunning()"
          (click)="startEval(tasks)"
        >
          Run eval
        </button>
        <span class="badge">{{ evalStatus() }}</span>
        @if (averageScore() !== null) {
          <span class="badge">average score: {{ averageScore() }}</span>
        }
      </div>
      @for (result of results(); track $index) {
        <details class="result">
          <summary>
            <span class="badge">{{ result.score }}</span>
            {{ result.test_case.task }}
          </summary>
          <pre class="raw">{{ result.output }}</pre>
        </details>
      }
    }
  `,
  styles: `
    textarea {
      width: 100%;
      font-family: monospace;
      font-size: 12px;
    }
    .raw {
      white-space: pre-wrap;
      min-height: 60px;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px;
    }
    .error {
      color: var(--error, #c00);
    }
    .result {
      margin: 6px 0;
    }
    .result summary {
      cursor: pointer;
    }
  `,
})
export class DatasetPanel {
  private readonly api = inject(ClaudeApi);
  protected abort?: AbortController;

  protected readonly prefill = PREFILL;
  protected readonly stopLabel = JSON.stringify(STOP_SEQUENCES);

  protected readonly prompt = signal(DATASET_PROMPT);
  protected readonly raw = signal('');
  protected readonly running = signal(false);
  protected readonly status = signal<
    'idle' | 'streaming' | StreamEnd | 'error'
  >('idle');

  /** Parsed only once the reply is complete, like json.loads(text). */
  protected readonly parsed = computed<{ tasks?: TestCase[]; error?: string }>(
    () => {
      if (this.status() !== 'complete') return {};
      try {
        return { tasks: JSON.parse(this.raw()) };
      } catch (error) {
        return { error: String(error) };
      }
    },
  );

  protected async generate(): Promise<void> {
    const messages: ChatMessage[] = [
      { role: 'user', content: this.prompt() },
      { role: 'assistant', content: PREFILL },
    ];
    const abort = (this.abort = new AbortController());
    this.raw.set('');
    this.status.set('streaming');
    this.running.set(true);
    try {
      const end = await this.api.streamStateless(
        messages,
        undefined,
        (chunk) => this.raw.update((text) => text + chunk),
        abort.signal,
        STOP_SEQUENCES,
      );
      this.status.set(end);
    } catch (error) {
      this.raw.set(String(error));
      this.status.set('error');
    }
    this.running.set(false);
  }

  // --- Eval pipeline: runPrompt -> runTestCase -> runEval ---

  protected readonly results = signal<EvalResult[]>([]);
  protected readonly evalRunning = signal(false);
  protected readonly evalStatus = signal('not run');
  protected readonly averageScore = computed(() => {
    const results = this.results();
    if (results.length === 0) return null;
    const total = results.reduce((sum, r) => sum + r.score, 0);
    return (total / results.length).toFixed(1);
  });

  protected async startEval(dataset: TestCase[]): Promise<void> {
    this.results.set([]);
    this.evalRunning.set(true);
    this.evalStatus.set(`running 0/${dataset.length}`);
    try {
      await this.runEval(dataset);
      this.evalStatus.set('complete');
    } catch (error) {
      this.evalStatus.set(`error: ${String(error)}`);
    }
    this.evalRunning.set(false);
  }

  /** Merges the prompt and test case input, then returns the result. */
  private async runPrompt(testCase: TestCase): Promise<string> {
    const prompt = `
Please solve the following task:

${testCase.task}
`;
    const messages: ChatMessage[] = [{ role: 'user', content: prompt }];
    return this.api.chat(messages);
  }

  /** Calls runPrompt, then grades the result. */
  private async runTestCase(testCase: TestCase): Promise<EvalResult> {
    const output = await this.runPrompt(testCase);

    // TODO - Grading
    const score = 10;

    return { output, test_case: testCase, score };
  }

  /** Calls runTestCase with each case, in order, and collects the results. */
  private async runEval(dataset: TestCase[]): Promise<EvalResult[]> {
    const results: EvalResult[] = [];
    for (const testCase of dataset) {
      const result = await this.runTestCase(testCase);
      results.push(result);
      // Show each result as soon as it is in, rather than all at the end.
      this.results.set([...results]);
      this.evalStatus.set(`running ${results.length}/${dataset.length}`);
    }
    return results;
  }
}

import { Component, computed, inject, signal } from '@angular/core';
import {
  PromptEvalResult,
  PromptEvaluator,
  PromptTestCase,
  averageScore,
} from '../prompt-evaluator';

const TASK_DESCRIPTION =
  'Write a compact, concise 1 day meal plan for a single athlete';

/** The placeholders every prompt version fills, and what each one holds. */
const INPUT_SPEC: Record<string, string> = {
  height: "Athlete's height in cm",
  weight: "Athlete's weight in kg",
  goal: 'Goal of the athlete',
  restrictions: 'Dietary restrictions of the athlete',
};

/** Things every meal plan must have, whatever the test case. */
const EXTRA_CRITERIA = `The output should include:
- Daily caloric total
- Macronutrient breakdown
- Meals with exact foods, portions, and timing`;

const ATHLETE_LINES = `- Height: {height}
- Weight: {weight}
- Goal: {goal}
- Dietary restrictions: {restrictions}`;

const GUIDELINES = `Guidelines:
1. Include accurate daily calorie amount
2. Show protein, fat, and carb amounts
3. Specify when to eat each meal
4. Use only foods that fit restrictions
5. List all portion sizes in grams
6. Keep budget-friendly if mentioned`;

const EXAMPLE = `Here is an example with a sample input and an ideal output:
<sample_input>
- Height: 170 cm
- Weight: 62 kg
- Goal: Improve 10k running time
- Dietary restrictions: Vegetarian
</sample_input>
<ideal_output>
Daily total: ~2,600 kcal | Protein 120 g · Carbs 360 g · Fat 75 g

07:00 Breakfast (650 kcal): 80 g rolled oats, 250 ml milk, 1 banana (120 g), 15 g peanut butter
10:30 Snack (300 kcal): 200 g Greek yogurt, 30 g granola
13:00 Lunch (750 kcal): 150 g cooked quinoa, 150 g chickpeas, 100 g spinach, 50 g feta, 15 ml olive oil
16:30 Pre-run (250 kcal): 2 rice cakes (20 g), 20 g honey, 1 apple (150 g)
19:30 Dinner (650 kcal): 200 g firm tofu, 200 g cooked brown rice, 150 g mixed vegetables, 10 ml sesame oil
</ideal_output>
This example meets every guideline: the calorie total and macros come first, each meal has a time, and every food has a portion in grams.`;

interface PromptVersion {
  id: string;
  label: string;
  /** The technique this version adds, shown above its template. */
  technique: string;
  template: string;
}

/**
 * The course's prompt, improved one technique at a time. Each version keeps
 * what came before it, so the score change shows what the new technique
 * added.
 */
const VERSIONS: PromptVersion[] = [
  {
    id: 'v1',
    label: '1. Baseline',
    technique:
      'A first attempt: a vague question with the inputs. The eval measures where we start.',
    template: `What should this person eat?

${ATHLETE_LINES}`,
  },
  {
    id: 'v2',
    label: '2. Clear and direct',
    technique:
      'Open with a plain instruction that says exactly what to produce: an action verb and the task, as you would brief a new colleague.',
    template: `Generate a one-day meal plan for an athlete that meets their dietary restrictions.

${ATHLETE_LINES}`,
  },
  {
    id: 'v3',
    label: '3. Be specific',
    technique:
      'Add guidelines: the qualities the output must have, or the steps to follow. Here, the things the grader checks for.',
    template: `Generate a one-day meal plan for an athlete that meets their dietary restrictions.

${ATHLETE_LINES}

${GUIDELINES}`,
  },
  {
    id: 'v4',
    label: '4. XML tags',
    technique:
      'Wrap the inputs in XML tags so Claude can tell the data apart from the instructions. Matters most when inputs are long.',
    template: `Generate a one-day meal plan for an athlete that meets their dietary restrictions.

<athlete_information>
${ATHLETE_LINES}
</athlete_information>

${GUIDELINES}`,
  },
  {
    id: 'v5',
    label: '5. Examples',
    technique:
      'Add a sample input with an ideal output (one-shot), in their own tags, and say why the output is good.',
    template: `Generate a one-day meal plan for an athlete that meets their dietary restrictions.

<athlete_information>
${ATHLETE_LINES}
</athlete_information>

${GUIDELINES}

${EXAMPLE}`,
  },
];

interface VersionRun {
  status: string;
  results: (PromptEvalResult | undefined)[];
}

@Component({
  selector: 'lab-prompt-engineering-panel',
  template: `
    <h2>Prompt engineering</h2>
    <p class="hint">
      Improve a prompt one technique at a time and measure each version with an
      eval. Generate a dataset of athletes, then run each prompt version on it:
      Claude grades every meal plan against the test case's criteria and the
      mandatory criteria below, and the scoreboard compares the averages.
    </p>

    <h3>1. Dataset</h3>
    <label class="field">
      Task description
      <input
        [value]="taskDescription()"
        (input)="taskDescription.set($any($event.target).value)"
      />
    </label>
    <p class="hint">
      Prompt inputs:
      @for (entry of inputSpec; track entry[0]) {
        <code>{{ '{' + entry[0] + '}' }}</code> {{ entry[1] }}.
      }
    </p>
    <div class="row">
      <label
        >Test cases
        <input
          type="number"
          min="1"
          max="10"
          [value]="caseCount()"
          (input)="caseCount.set(+$any($event.target).value || 1)"
      /></label>
      <button type="button" [disabled]="busy()" (click)="generate()">
        Generate dataset
      </button>
      <span class="badge">{{ datasetStatus() }}</span>
    </div>
    @if (dataset().length) {
      <ol>
        @for (testCase of dataset(); track $index) {
          <li>
            <strong>{{ testCase.scenario }}</strong>
            <div class="hint">
              @for (input of entries(testCase.prompt_inputs); track input[0]) {
                <span class="badge">{{ input[0] }}: {{ input[1] }}</span>
              }
            </div>
            <ul class="hint">
              @for (criterion of testCase.solution_criteria; track $index) {
                <li>{{ criterion }}</li>
              }
            </ul>
          </li>
        }
      </ol>
    }

    <h3>2. Mandatory criteria</h3>
    <p class="hint">
      Every output must meet these. The grader scores 3 or lower if one is
      missing.
    </p>
    <textarea
      rows="4"
      [value]="extraCriteria()"
      (input)="extraCriteria.set($any($event.target).value)"
    ></textarea>

    <h3>3. Prompt versions</h3>
    <div class="row tabs">
      @for (version of versions; track version.id) {
        <button
          type="button"
          [class.secondary]="version.id !== selectedId()"
          (click)="selectedId.set(version.id)"
        >
          {{ version.label }}
          @if (scoreOf(version.id); as score) {
            <span class="badge">{{ score }}</span>
          }
        </button>
      }
    </div>
    <p class="hint">{{ selected().technique }}</p>
    <textarea
      rows="14"
      [value]="templates()[selectedId()]"
      (input)="setTemplate($any($event.target).value)"
    ></textarea>
    <div class="row">
      <button
        type="button"
        [disabled]="busy() || !dataset().length"
        (click)="runVersions([selectedId()])"
      >
        Run eval for this version
      </button>
      <button
        type="button"
        class="secondary"
        [disabled]="busy() || !dataset().length"
        (click)="runVersions(versionIds)"
      >
        Run all versions
      </button>
      <button
        type="button"
        class="secondary"
        [disabled]="busy()"
        (click)="resetTemplate()"
      >
        Reset template
      </button>
      @if (runs()[selectedId()]; as run) {
        <span class="badge">{{ run.status }}</span>
      }
    </div>

    <h3>Scoreboard</h3>
    <table>
      <thead>
        <tr>
          <th>Version</th>
          <th>Average score</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        @for (version of versions; track version.id) {
          <tr [class.current]="version.id === selectedId()">
            <td>{{ version.label }}</td>
            <td>
              @if (scoreOf(version.id); as score) {
                <span class="bar" [style.width.%]="+score * 10"></span>
                {{ score }}
              } @else {
                –
              }
            </td>
            <td>{{ runs()[version.id]?.status ?? 'not run' }}</td>
          </tr>
        }
      </tbody>
    </table>

    @if (runs()[selectedId()]; as run) {
      <h3>Results: {{ selected().label }}</h3>
      @for (result of run.results; track $index) {
        @if (result) {
          <details class="result">
            <summary>
              <span class="badge">{{ result.score }}</span>
              {{ result.test_case.scenario }}
            </summary>
            @if (result.error) {
              <p class="error">{{ result.error }}</p>
            } @else {
              <h4>Grader reasoning</h4>
              <p>{{ result.reasoning }}</p>
              <div class="grade">
                <div>
                  <h4>Strengths</h4>
                  <ul>
                    @for (item of result.strengths; track $index) {
                      <li>{{ item }}</li>
                    }
                  </ul>
                </div>
                <div>
                  <h4>Weaknesses</h4>
                  <ul>
                    @for (item of result.weaknesses; track $index) {
                      <li>{{ item }}</li>
                    }
                  </ul>
                </div>
              </div>
            }
            <h4>Prompt sent</h4>
            <pre class="raw">{{ result.prompt }}</pre>
            <h4>Output</h4>
            <pre class="raw">{{ result.output }}</pre>
          </details>
        }
      }
    }
  `,
  styles: `
    textarea,
    .field input {
      width: 100%;
      font-family: monospace;
      font-size: 12px;
      box-sizing: border-box;
    }
    .field {
      display: block;
      margin: 6px 0;
    }
    input[type='number'] {
      width: 4em;
    }
    .tabs {
      flex-wrap: wrap;
    }
    .raw {
      white-space: pre-wrap;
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
    .grade {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    table {
      border-collapse: collapse;
      width: 100%;
      font-size: 13px;
    }
    th,
    td {
      text-align: left;
      padding: 4px 8px;
      border-bottom: 1px solid var(--border);
    }
    tr.current {
      background: var(--assistant-bg);
    }
    .bar {
      display: inline-block;
      height: 8px;
      max-width: 120px;
      background: var(--accent);
      border-radius: 4px;
      margin-right: 6px;
      vertical-align: middle;
    }
  `,
})
export class PromptEngineeringPanel {
  private readonly evaluator = inject(PromptEvaluator);

  protected readonly versions = VERSIONS;
  protected readonly versionIds = VERSIONS.map((v) => v.id);
  protected readonly inputSpec = Object.entries(INPUT_SPEC);
  protected readonly entries = Object.entries;

  protected readonly taskDescription = signal(TASK_DESCRIPTION);
  protected readonly caseCount = signal(3);
  protected readonly extraCriteria = signal(EXTRA_CRITERIA);
  protected readonly dataset = signal<PromptTestCase[]>([]);
  protected readonly datasetStatus = signal('no dataset');

  protected readonly selectedId = signal(VERSIONS[0].id);
  protected readonly selected = computed(
    () => VERSIONS.find((v) => v.id === this.selectedId()) ?? VERSIONS[0],
  );
  /** Each version's template, editable; starts as the built-in one. */
  protected readonly templates = signal<Record<string, string>>(
    Object.fromEntries(VERSIONS.map((v) => [v.id, v.template])),
  );
  protected readonly runs = signal<Record<string, VersionRun>>({});
  protected readonly busy = signal(false);

  protected scoreOf(id: string): string | null {
    const results = this.runs()[id]?.results;
    if (!results || results.some((r) => !r)) return null;
    const score = averageScore(results as PromptEvalResult[]);
    return score === null ? null : score.toFixed(1);
  }

  protected setTemplate(text: string): void {
    this.templates.update((t) => ({ ...t, [this.selectedId()]: text }));
  }

  protected resetTemplate(): void {
    this.setTemplate(this.selected().template);
  }

  protected async generate(): Promise<void> {
    const count = Math.min(Math.max(this.caseCount(), 1), 10);
    this.busy.set(true);
    this.dataset.set([]);
    // A new dataset makes old scores incomparable.
    this.runs.set({});
    this.datasetStatus.set('generating ideas');
    try {
      await this.evaluator.generateDataset(
        this.taskDescription(),
        INPUT_SPEC,
        count,
        (testCase) => {
          this.dataset.update((d) => [...d, testCase]);
          this.datasetStatus.set(
            `generating ${this.dataset().length}/${count}`,
          );
        },
      );
      this.datasetStatus.set(`${this.dataset().length} test cases`);
    } catch (error) {
      this.datasetStatus.set(`error: ${String(error)}`);
    }
    this.busy.set(false);
  }

  /** Runs the given versions one after another on the current dataset. */
  protected async runVersions(ids: string[]): Promise<void> {
    const dataset = this.dataset();
    this.busy.set(true);
    for (const id of ids) {
      this.setRun(id, {
        status: `running 0/${dataset.length}`,
        results: dataset.map(() => undefined),
      });
      let done = 0;
      try {
        await this.evaluator.runEvaluation(
          this.templates()[id],
          dataset,
          this.taskDescription(),
          this.extraCriteria(),
          (result, index) => {
            done++;
            const results = [...this.runs()[id].results];
            results[index] = result;
            this.setRun(id, {
              status: `running ${done}/${dataset.length}`,
              results,
            });
          },
        );
        const errors = this.runs()[id].results.filter((r) => r?.error).length;
        this.setRun(id, {
          ...this.runs()[id],
          status: errors ? `complete, ${errors} failed` : 'complete',
        });
      } catch (error) {
        this.setRun(id, {
          ...this.runs()[id],
          status: `error: ${String(error)}`,
        });
      }
    }
    this.busy.set(false);
  }

  private setRun(id: string, run: VersionRun): void {
    this.runs.update((runs) => ({ ...runs, [id]: run }));
  }
}

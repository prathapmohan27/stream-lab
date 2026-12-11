import { Injectable, inject } from '@angular/core';
import { ChatMessage, ClaudeApi } from './claude-api';

/**
 * A generic prompt evaluator, like the course's PromptEvaluator class:
 * 1. generateDataset: Claude invents test cases. Each one has the inputs to
 *    fill a prompt template with, and the criteria a good answer meets.
 * 2. runEvaluation: fills the template with each test case, runs it, and has
 *    Claude grade the output against the criteria plus any extra criteria.
 * Change the prompt, run again, and compare the average scores.
 */

/** The reply starts inside a ```json block and stops at the closing fence. */
const JSON_PREFILL = '```json';
const STOP_SEQUENCES = ['```'];

/** One item of the dataset. */
export interface PromptTestCase {
  /** One value per placeholder in the prompt template, e.g. { height: '180 cm' }. */
  prompt_inputs: Record<string, string>;
  /** What a good answer for these inputs must do. */
  solution_criteria: string[];
  /** The scenario Claude had in mind for this case. */
  scenario: string;
}

export interface PromptEvalResult {
  test_case: PromptTestCase;
  /** The prompt sent to Claude, after the inputs were filled in. */
  prompt: string;
  output: string;
  score: number;
  reasoning: string;
  strengths: string[];
  weaknesses: string[];
  /** Set if running or grading this case failed; score is then 0. */
  error?: string;
}

/**
 * Fills {name} placeholders, like Python's str.format. A placeholder with no
 * input is left as it is, so a typo shows up in the prompt sent.
 */
export function renderTemplate(
  template: string,
  inputs: Record<string, string>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in inputs ? inputs[key] : match,
  );
}

/** The mean score of a run, or null before any result is in. */
export function averageScore(results: PromptEvalResult[]): number | null {
  if (results.length === 0) return null;
  return results.reduce((sum, r) => sum + r.score, 0) / results.length;
}

@Injectable({ providedIn: 'root' })
export class PromptEvaluator {
  private readonly api = inject(ClaudeApi);

  /**
   * Asks for `count` different scenarios first, then writes one test case per
   * scenario. Asking for the ideas in one go keeps the cases from all looking
   * alike.
   */
  async generateDataset(
    taskDescription: string,
    inputSpec: Record<string, string>,
    count: number,
    onCase?: (testCase: PromptTestCase) => void,
  ): Promise<PromptTestCase[]> {
    const ideas = await this.generateIdeas(taskDescription, inputSpec, count);
    const dataset: PromptTestCase[] = [];
    for (const idea of ideas.slice(0, count)) {
      const testCase = await this.generateTestCase(
        taskDescription,
        inputSpec,
        idea,
      );
      dataset.push(testCase);
      onCase?.(testCase);
    }
    return dataset;
  }

  /**
   * Runs every test case at once and grades each output. A case that fails
   * (an API error, or a grade that is not JSON) is kept with score 0 and its
   * error, so one bad case does not lose the others.
   */
  runEvaluation(
    template: string,
    dataset: PromptTestCase[],
    taskDescription: string,
    extraCriteria: string,
    onResult?: (result: PromptEvalResult, index: number) => void,
  ): Promise<PromptEvalResult[]> {
    return Promise.all(
      dataset.map(async (testCase, index) => {
        const result = await this.runTestCase(
          template,
          testCase,
          taskDescription,
          extraCriteria,
        );
        onResult?.(result, index);
        return result;
      }),
    );
  }

  private async runTestCase(
    template: string,
    testCase: PromptTestCase,
    taskDescription: string,
    extraCriteria: string,
  ): Promise<PromptEvalResult> {
    const prompt = renderTemplate(template, testCase.prompt_inputs);
    let output = '';
    try {
      output = await this.api.chat([{ role: 'user', content: prompt }]);
      const grade = await this.grade(
        taskDescription,
        testCase,
        output,
        extraCriteria,
      );
      return { test_case: testCase, prompt, output, ...grade };
    } catch (error) {
      return {
        test_case: testCase,
        prompt,
        output,
        score: 0,
        reasoning: '',
        strengths: [],
        weaknesses: [],
        error: String(error),
      };
    }
  }

  private async generateIdeas(
    taskDescription: string,
    inputSpec: Record<string, string>,
    count: number,
  ): Promise<string[]> {
    const prompt = `Generate ${count} unique, diverse ideas for testing a prompt that accomplishes this task:

<task_description>
${taskDescription}
</task_description>

The prompt will receive the following inputs:
<prompt_inputs>
${describeInputs(inputSpec)}
</prompt_inputs>

Each idea should represent a distinct scenario or example that tests a different aspect of the task.

Output Format:
Provide your response as a JSON array of strings, where each string is a brief description of one idea.

Example:
\`\`\`json
[
  "Testing with technical computer science terminology",
  "Testing with medical research findings",
  "Testing with complex mathematical concepts"
]
\`\`\`

Ensure each idea is:
- Clearly distinct from the others
- Relevant to the task description
- Specific enough to guide generation of a full test case
- Quick to solve without requiring extensive computation or multi-step processing
- Solvable with no more than 400 words of output

Respond only with the JSON array.`;
    return this.askJson<string[]>(prompt);
  }

  private async generateTestCase(
    taskDescription: string,
    inputSpec: Record<string, string>,
    idea: string,
  ): Promise<PromptTestCase> {
    const keys = Object.keys(inputSpec);
    const example = Object.fromEntries(
      keys.map((key) => [key, `EXAMPLE_VALUE for ${key}`]),
    );
    const prompt = `Generate a single detailed test case for a prompt evaluation based on:

<task_description>
${taskDescription}
</task_description>

<specific_idea>
${idea}
</specific_idea>

<allowed_input_keys>
${describeInputs(inputSpec)}
</allowed_input_keys>

Output Format:
\`\`\`json
{
  "prompt_inputs": ${JSON.stringify(example, null, 2).replace(/\n/g, '\n  ')},
  "solution_criteria": ["criterion 1", "criterion 2"]
}
\`\`\`

IMPORTANT REQUIREMENTS:
- You MUST ONLY use these exact input keys in your prompt_inputs: ${keys.join(', ')}
- Do NOT add any additional keys to prompt_inputs
- All keys listed in allowed_input_keys must be included in your response
- Make the test case realistic and practically useful
- Include 1 to 4 concise, measurable solution criteria
- The solution criteria should ONLY address the direct requirements of the task description and the generated prompt_inputs
- Avoid over-specifying criteria with requirements that go beyond the core task
- Keep the solution criteria simple and focused on the essential elements

Respond only with the JSON object.`;
    const testCase = await this.askJson<Omit<PromptTestCase, 'scenario'>>(
      prompt,
    );
    return { ...testCase, scenario: idea };
  }

  /**
   * The model grader. The extra criteria are mandatory: breaking any of them
   * caps the score at 3, which is how the eval checks things every answer
   * must have, whatever the test case.
   */
  private async grade(
    taskDescription: string,
    testCase: PromptTestCase,
    output: string,
    extraCriteria: string,
  ): Promise<Pick<
    PromptEvalResult,
    'score' | 'reasoning' | 'strengths' | 'weaknesses'
  >> {
    const extraSection = extraCriteria.trim()
      ? `
Mandatory Requirements - ANY VIOLATION MEANS AUTOMATIC FAILURE (score of 3 or lower):
<extra_important_criteria>
${extraCriteria.trim()}
</extra_important_criteria>
`
      : '';
    const prompt = `Your task is to evaluate the following AI-generated solution with EXTREME RIGOR.

Original task description:
<task_description>
${taskDescription}
</task_description>

Original task inputs:
<task_inputs>
${JSON.stringify(testCase.prompt_inputs, null, 2)}
</task_inputs>

Solution to Evaluate:
<solution>
${output}
</solution>

Criteria you should use to evaluate the solution:
<criteria>
${testCase.solution_criteria.map((c) => `- ${c}`).join('\n')}
</criteria>
${extraSection}
Scoring Guidelines:
* Score 1-3: Solution fails to meet one or more MANDATORY requirements
* Score 4-6: Solution meets all mandatory requirements but has significant deficiencies in secondary criteria
* Score 7-8: Solution meets all mandatory requirements and most secondary criteria, with minor issues
* Score 9-10: Solution meets all mandatory and secondary criteria

IMPORTANT SCORING INSTRUCTIONS:
* Grade the output based ONLY on the listed criteria. Do not add your own extra requirements.
* If a solution meets all of the mandatory and secondary criteria give it a 10
* Don't complain that the solution "only" meets the mandatory and secondary criteria. Solutions shouldn't go above and beyond - they should meet the exact listed criteria.
* ANY violation of a mandatory requirement MUST result in a score of 3 or lower
* The full 1-10 scale should be utilized - don't hesitate to give low scores when warranted

Output Format
Provide your evaluation as a structured JSON object with the following fields, in this specific order:
- "strengths": An array of 1-3 key strengths
- "weaknesses": An array of 1-3 key areas for improvement
- "reasoning": A concise explanation of your overall assessment
- "score": A number between 1-10

Respond with JSON. Keep your response concise and direct.`;
    return this.askJson(prompt);
  }

  /** Sends one prompt with the ```json prefill and parses the reply. */
  private async askJson<T>(prompt: string): Promise<T> {
    const messages: ChatMessage[] = [
      { role: 'user', content: prompt },
      { role: 'assistant', content: JSON_PREFILL },
    ];
    const text = await this.api.chat(messages, undefined, STOP_SEQUENCES);
    return JSON.parse(text) as T;
  }
}

function describeInputs(inputSpec: Record<string, string>): string {
  return Object.entries(inputSpec)
    .map(([key, description]) => `"${key}": ${description}`)
    .join('\n');
}

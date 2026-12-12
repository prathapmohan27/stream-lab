/**
 * Tool functions: plain functions Claude can ask us to run when it needs data
 * it does not have (like the current time) or needs to take an action.
 *
 * The rules from the course:
 * - Descriptive names for the function and its parameters.
 * - Validate inputs and throw when they are empty or invalid.
 * - Write error messages for Claude: it reads them and can retry with
 *   corrected arguments.
 */

/** The strftime directives getCurrentDatetime understands. */
const DIRECTIVES: Record<string, (d: Date) => string> = {
  Y: (d) => String(d.getFullYear()),
  y: (d) => pad(d.getFullYear() % 100),
  m: (d) => pad(d.getMonth() + 1),
  d: (d) => pad(d.getDate()),
  H: (d) => pad(d.getHours()),
  I: (d) => pad(d.getHours() % 12 || 12),
  M: (d) => pad(d.getMinutes()),
  S: (d) => pad(d.getSeconds()),
  p: (d) => (d.getHours() < 12 ? 'AM' : 'PM'),
  A: (d) => d.toLocaleDateString('en-US', { weekday: 'long' }),
  a: (d) => d.toLocaleDateString('en-US', { weekday: 'short' }),
  B: (d) => d.toLocaleDateString('en-US', { month: 'long' }),
  b: (d) => d.toLocaleDateString('en-US', { month: 'short' }),
  '%': () => '%',
};

export const SUPPORTED_DIRECTIVES = Object.keys(DIRECTIVES).map((k) => `%${k}`);

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Returns the current local date and time, formatted with Python strftime
 * directives (the course's tool is Python, and Claude knows these codes).
 */
export function getCurrentDatetime(
  dateFormat = '%Y-%m-%d %H:%M:%S',
  now = new Date(),
): string {
  if (!dateFormat) {
    throw new Error('date_format cannot be empty');
  }
  return dateFormat.replace(/%(.?)/g, (match, code: string) => {
    const format = DIRECTIVES[code];
    if (!format) {
      throw new Error(
        `date_format has an unsupported directive "${match}". ` +
          `Use only: ${SUPPORTED_DIRECTIVES.join(' ')}`,
      );
    }
    return format(now);
  });
}

/**
 * What Claude reads to decide when and how to call a tool. Same shape as the
 * SDK's ToolParam (`name`, `description`, `input_schema`); the SDK lives in
 * the api app, so the web app keeps its own type for the same type safety.
 */
export interface ToolSchema {
  name: string;
  /** What the tool does, when to use it, and what it returns: 3-4 sentences. */
  description: string;
  /** A JSON Schema for the function's arguments. */
  input_schema: {
    type: 'object';
    properties: Record<string, JsonSchemaProperty>;
    required?: string[];
  };
}

export interface JsonSchemaProperty {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  description: string;
  default?: unknown;
  enum?: unknown[];
}

/** Named `<function>Schema` so each schema stays paired with its function. */
export const getCurrentDatetimeSchema: ToolSchema = {
  name: 'get_current_datetime',
  description:
    'Returns the current local date and time as a string, formatted with the given ' +
    'format. Use it whenever the answer depends on the current date, day of the week ' +
    'or time, since you cannot know these yourself. Returns only the formatted ' +
    'datetime, for example "2024-01-15 14:30:25" for the default format.',
  input_schema: {
    type: 'object',
    properties: {
      date_format: {
        type: 'string',
        description:
          'The format of the returned datetime, using Python strftime format codes. ' +
          `Supported codes: ${SUPPORTED_DIRECTIVES.join(' ')}. ` +
          'For example "%H:%M" returns just the hour and minute, like "14:30".',
        default: '%Y-%m-%d %H:%M:%S',
      },
    },
    required: [],
  },
};

/**
 * What running a tool produces: its output, or the error message Claude
 * would get back so it can fix its arguments and call again.
 */
export type ToolRun = { output: string } | { error: string };

export function runTool(run: () => string): ToolRun {
  try {
    return { output: run() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** The schemas sent to Claude in `tools`. */
export const TOOL_SCHEMAS: ToolSchema[] = [getCurrentDatetimeSchema];

/**
 * Runs the tool a tool_use block names, with the block's input as its
 * arguments (Python's `get_current_datetime(**tool_use.input)`). Throws, with
 * a message for Claude, when the tool is unknown or an argument is wrong.
 */
export function callTool(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'get_current_datetime': {
      const dateFormat = input['date_format'];
      if (dateFormat !== undefined && typeof dateFormat !== 'string') {
        throw new Error('date_format must be a string');
      }
      return getCurrentDatetime(dateFormat);
    }
    default:
      throw new Error(`Unknown tool "${name}"`);
  }
}

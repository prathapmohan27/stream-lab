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

import { signal } from '@angular/core';
import { TEXT_EDITOR_NAMES, runTextEditor } from './text-editor';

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
 * Formats a date with the strftime directives above. `argName` names the
 * format in the error, for Claude: which argument to fix.
 */
export function formatDatetime(date: Date, format: string, argName = 'format'): string {
  return format.replace(/%(.?)/g, (match, code: string) => {
    const directive = DIRECTIVES[code];
    if (!directive) {
      throw new Error(
        `${argName} has an unsupported directive "${match}". ` +
          `Use only: ${SUPPORTED_DIRECTIVES.join(' ')}`,
      );
    }
    return directive(date);
  });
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
  return formatDatetime(now, dateFormat, 'date_format');
}

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const WEEKDAYS = [
  'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
];

/** What each directive matches when parsing, as a regex group. */
const PARSE_PATTERNS: Record<string, string> = {
  Y: '(\\d{4})',
  y: '(\\d{2})',
  m: '(\\d{1,2})',
  d: '(\\d{1,2})',
  H: '(\\d{1,2})',
  I: '(\\d{1,2})',
  M: '(\\d{1,2})',
  S: '(\\d{1,2})',
  p: '(am|pm)',
  B: `(${MONTHS.join('|')})`,
  b: `(${MONTHS.map((m) => m.slice(0, 3)).join('|')})`,
  A: `(${WEEKDAYS.join('|')})`,
  a: `(${WEEKDAYS.map((d) => d.slice(0, 3)).join('|')})`,
};

/**
 * Python's datetime.strptime for the directives above: reads `text` as local
 * time laid out by `format`. Throws when the text doesn't match the format
 * or names a date that doesn't exist, like February 30.
 */
export function parseDatetime(text: string, format: string): Date {
  const codes: string[] = [];
  let pattern = '';
  for (let i = 0; i < format.length; i++) {
    const char = format[i];
    if (char !== '%') {
      pattern += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      continue;
    }
    const code = format[++i] ?? '';
    if (code === '%') {
      pattern += '%';
    } else if (PARSE_PATTERNS[code]) {
      codes.push(code);
      pattern += PARSE_PATTERNS[code];
    } else {
      throw new Error(
        `"%${code}" is not a supported directive. ` +
          `Use only: ${Object.keys(PARSE_PATTERNS).map((k) => `%${k}`).join(' ')} %%`,
      );
    }
  }
  const match = new RegExp(`^${pattern}$`, 'i').exec(text.trim());
  if (!match) {
    throw new Error(`"${text}" does not match the format "${format}"`);
  }

  let year = 1900, month = 0, day = 1, hour = 0, minute = 0, second = 0;
  let pm: boolean | null = null;
  codes.forEach((code, index) => {
    const value = match[index + 1].toLowerCase();
    switch (code) {
      case 'Y': year = Number(value); break;
      // Python's rule: 69-99 are 1900s, 00-68 are 2000s.
      case 'y': year = Number(value) + (Number(value) < 69 ? 2000 : 1900); break;
      case 'm': month = Number(value) - 1; break;
      case 'd': day = Number(value); break;
      case 'H': case 'I': hour = Number(value); break;
      case 'M': minute = Number(value); break;
      case 'S': second = Number(value); break;
      case 'p': pm = value === 'pm'; break;
      case 'B': month = MONTHS.indexOf(value); break;
      case 'b': month = MONTHS.findIndex((m) => m.startsWith(value)); break;
      // Weekday names are checked by the pattern but don't set the date.
    }
  });
  if (codes.includes('I')) {
    if (hour < 1 || hour > 12) throw new Error(`"${text}" has an hour outside 1-12`);
    hour = (hour % 12) + (pm ? 12 : 0);
  }

  const date = new Date(year, month, day, hour, minute, second);
  date.setFullYear(year); // years 0-99 would otherwise mean 1900-1999
  if (
    date.getMonth() !== month ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    throw new Error(`"${text}" is not a valid date and time`);
  }
  return date;
}

export const DURATION_UNITS = [
  'seconds', 'minutes', 'hours', 'days', 'weeks', 'months', 'years',
] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

/** The course's output format: "Monday, June 27, 2050 12:00:00 AM". */
export const DURATION_OUTPUT_FORMAT = '%A, %B %d, %Y %I:%M:%S %p';

/**
 * Adds a duration to a date and time, because Claude isn't reliable at date
 * arithmetic. A month or year added to a day the target month lacks lands on
 * its last day: Jan 31 + 1 month is Feb 28 (or 29).
 */
export function addDurationToDatetime(
  datetimeStr: string,
  duration = 0,
  unit = 'days',
  inputFormat = '%Y-%m-%d',
): string {
  if (!datetimeStr) {
    throw new Error('datetime_str cannot be empty');
  }
  if (!Number.isFinite(duration)) {
    throw new Error('duration must be a number');
  }
  const date = parseDatetime(datetimeStr, inputFormat);

  switch (unit as DurationUnit) {
    case 'seconds':
      date.setTime(date.getTime() + duration * 1000);
      break;
    case 'minutes':
      date.setTime(date.getTime() + duration * 60_000);
      break;
    case 'hours':
      date.setTime(date.getTime() + duration * 3_600_000);
      break;
    case 'days':
    case 'weeks': {
      // Calendar days, so a DST change doesn't shift the time of day.
      const days = duration * (unit === 'weeks' ? 7 : 1);
      const whole = Math.trunc(days);
      date.setDate(date.getDate() + whole);
      date.setTime(date.getTime() + (days - whole) * 86_400_000);
      break;
    }
    case 'months':
    case 'years': {
      if (!Number.isInteger(duration)) {
        throw new Error(`duration must be a whole number of ${unit}`);
      }
      const months = duration * (unit === 'years' ? 12 : 1);
      const day = date.getDate();
      date.setDate(1);
      date.setMonth(date.getMonth() + months);
      const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
      date.setDate(Math.min(day, lastDay));
      break;
    }
    default:
      throw new Error(
        `Unsupported unit "${unit}". Use one of: ${DURATION_UNITS.join(', ')}`,
      );
  }
  return formatDatetime(date, DURATION_OUTPUT_FORMAT);
}

export interface Reminder {
  content: string;
  /** As Claude sent it: ISO 8601, "YYYY-MM-DDTHH:MM:SS". */
  timestamp: string;
  /** When the tool ran. */
  setAt: Date;
}

/**
 * Reminders set_reminder has stored, newest last. A signal so the panel shows
 * them as Claude sets them; the course's version only prints them.
 */
export const reminders = signal<Reminder[]>([]);

/**
 * Sets a reminder for a date and time. Returns a confirmation for Claude;
 * the course's version returns nothing, which tells Claude less.
 */
export function setReminder(content: string, timestamp: string): string {
  if (!content.trim()) {
    throw new Error('content cannot be empty');
  }
  try {
    parseDatetime(timestamp, timestamp.length > 16 ? '%Y-%m-%dT%H:%M:%S' : '%Y-%m-%dT%H:%M');
  } catch {
    throw new Error(
      `timestamp "${timestamp}" must be an ISO 8601 local date and time, ` +
        'like "2050-06-27T09:30:00"',
    );
  }
  reminders.update((list) => [...list, { content, timestamp, setAt: new Date() }]);
  return `Reminder set for ${timestamp}: ${content}`;
}

export interface ArticleMeta {
  word_count: number;
  review: string;
}

export interface Article {
  abstract: string;
  meta: ArticleMeta;
  savedAt: Date;
}

/** Articles save_article has stored, newest last. */
export const articles = signal<Article[]>([]);

/**
 * The course's fine-grained tool calling example: its input has a long
 * string and a nested object, so buffered streaming visibly pauses on each.
 * Checks every field, because with eager_input_streaming the API no longer
 * validates the input against the schema.
 */
export function saveArticle(abstract: string, meta: ArticleMeta): string {
  if (!abstract.trim()) {
    throw new Error('abstract cannot be empty');
  }
  articles.update((list) => [...list, { abstract, meta, savedAt: new Date() }]);
  return `Saved the article (${meta.word_count} words)`;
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
  /** For an object: its own properties. */
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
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

export const addDurationToDatetimeSchema: ToolSchema = {
  name: 'add_duration_to_datetime',
  description:
    'Adds a duration to a date and time and returns the result. Use it for any date ' +
    'arithmetic, such as "177 days after Jan 1st" or "3 weeks from now", instead of ' +
    'working it out yourself. Months and years keep the day of the month, or use the ' +
    'last day of a shorter month. Returns the result like "Monday, June 27, 2050 12:00:00 AM".',
  input_schema: {
    type: 'object',
    properties: {
      datetime_str: {
        type: 'string',
        description:
          'The date and time to add the duration to, laid out as input_format says, ' +
          'for example "2050-01-01".',
      },
      duration: {
        type: 'number',
        description:
          'How many units to add. Negative to subtract. Must be whole for months and years.',
        default: 0,
      },
      unit: {
        type: 'string',
        description: 'The unit of duration.',
        enum: [...DURATION_UNITS],
        default: 'days',
      },
      input_format: {
        type: 'string',
        description:
          'The layout of datetime_str, using Python strftime format codes, for example ' +
          '"%Y-%m-%d" or "%Y-%m-%d %H:%M:%S".',
        default: '%Y-%m-%d',
      },
    },
    required: ['datetime_str'],
  },
};

export const setReminderSchema: ToolSchema = {
  name: 'set_reminder',
  description:
    'Sets a reminder that will notify the user at the given date and time. Use it when ' +
    'the user asks to be reminded of something. Work out the exact date first, with ' +
    'add_duration_to_datetime if it is relative. Returns a confirmation of the reminder set.',
  input_schema: {
    type: 'object',
    properties: {
      content: {
        type: 'string',
        description: 'What to remind the user of, for example "Doctor\'s appointment".',
      },
      timestamp: {
        type: 'string',
        description:
          'When to remind the user, as an ISO 8601 local date and time without a time ' +
          'zone: "YYYY-MM-DDTHH:MM:SS", for example "2050-06-27T09:00:00".',
      },
    },
    required: ['content', 'timestamp'],
  },
};

export const saveArticleSchema: ToolSchema = {
  name: 'save_article',
  description:
    'Saves a research article: its abstract and some metadata about it. Use it when ' +
    'the user asks you to write and save an article or paper. Write the full abstract ' +
    'yourself first. Returns a confirmation once the article is saved.',
  input_schema: {
    type: 'object',
    properties: {
      abstract: {
        type: 'string',
        description: 'The article\'s abstract: a few paragraphs summarizing the research.',
      },
      meta: {
        type: 'object',
        description: 'Metadata about the article.',
        properties: {
          word_count: {
            type: 'integer',
            description: 'How many words the abstract has.',
          },
          review: {
            type: 'string',
            description: 'A short critical review of the article, a paragraph or two.',
          },
        },
        required: ['word_count', 'review'],
      },
    },
    required: ['abstract', 'meta'],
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
export const TOOL_SCHEMAS: ToolSchema[] = [
  getCurrentDatetimeSchema,
  addDurationToDatetimeSchema,
  setReminderSchema,
];

/**
 * The course's run_tool: runs the tool a tool_use block names, with the
 * block's input as its arguments (Python's `get_current_datetime(**input)`).
 * Adding a tool means a function, a schema in TOOL_SCHEMAS and a case here.
 * Throws, with a message for Claude, when the tool is unknown or an argument
 * has the wrong type.
 */
export function callTool(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'get_current_datetime':
      return getCurrentDatetime(optional(input, 'date_format', 'string'));
    case 'add_duration_to_datetime':
      return addDurationToDatetime(
        required(input, 'datetime_str', 'string'),
        optional(input, 'duration', 'number'),
        optional(input, 'unit', 'string'),
        optional(input, 'input_format', 'string'),
      );
    case 'save_article': {
      const meta = input['meta'];
      if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) {
        // Without eager streaming the API can wrap a value it couldn't
        // validate in a string, so say exactly what shape is expected.
        throw new Error(
          `meta must be a JSON object like {"word_count": 120, "review": "..."}, ` +
            `not ${Array.isArray(meta) ? 'an array' : meta === null ? 'null' : `a ${typeof meta}`}`,
        );
      }
      const metaInput = meta as Record<string, unknown>;
      const wordCount = required(metaInput, 'word_count', 'number');
      if (!Number.isInteger(wordCount) || wordCount < 0) {
        throw new Error('meta.word_count must be a whole number of words');
      }
      return saveArticle(required(input, 'abstract', 'string'), {
        word_count: wordCount,
        review: required(metaInput, 'review', 'string'),
      });
    }
    case 'set_reminder':
      return setReminder(
        required(input, 'content', 'string'),
        required(input, 'timestamp', 'string'),
      );
    default:
      // Anthropic's text editor tool, named by version.
      if (TEXT_EDITOR_NAMES.includes(name)) return runTextEditor(input);
      throw new Error(`Unknown tool "${name}"`);
  }
}

type ArgType = 'string' | 'number';
type ArgValue<T extends ArgType> = T extends 'string' ? string : number;

function optional<T extends ArgType>(
  input: Record<string, unknown>,
  key: string,
  type: T,
): ArgValue<T> | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== type) throw new Error(`${key} must be a ${type}`);
  return value as ArgValue<T>;
}

function required<T extends ArgType>(
  input: Record<string, unknown>,
  key: string,
  type: T,
): ArgValue<T> {
  const value = optional(input, key, type);
  if (value === undefined) throw new Error(`${key} is required`);
  return value;
}

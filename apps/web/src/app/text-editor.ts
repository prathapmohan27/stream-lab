/**
 * The text editor tool's other half. Anthropic defines the tool (Claude knows
 * its commands and inputs), but running a command is up to us. Here the
 * "files" live in the browser, not on disk, so nothing Claude asks for can
 * touch a real file.
 *
 * Commands (text_editor_20250728; undo_edit is from text_editor_20250124):
 * - view        path, view_range?         a file with line numbers, or a folder's files
 * - create      path, file_text           write a whole file, new or not
 * - str_replace path, old_str, new_str    replace text that occurs exactly once
 * - insert      path, insert_line, insert_text   add lines after line N (0 = top)
 * - undo_edit   path                      put back the file before its last edit
 */
import { signal } from '@angular/core';

/** The tool names Claude uses for it, by version. */
export const TEXT_EDITOR_NAMES = ['str_replace_based_edit_tool', 'str_replace_editor'];

/** The file the panel opens first. */
export const SAMPLE_FILE = 'notes.md';

export const SAMPLE_FILES: Record<string, string> = {
  [SAMPLE_FILE]:
    '# Meeting notes\n' +
    '\n' +
    '## Attendees\n' +
    '- Matt\n' +
    '- Foggy\n' +
    '\n' +
    '## Decisions\n' +
    '- Ship the beta on Fridya\n' +
    '- Move the weekly sync to Tuesday\n' +
    '\n' +
    '## Open questions\n' +
    '- Who owns the release notes?\n',
};

/** Path (without "./") → contents. */
export const files = signal<Record<string, string>>({ ...SAMPLE_FILES });

/** Each file's contents before its edits, newest last, for undo_edit. */
const history = new Map<string, (string | undefined)[]>();

export interface EditLogEntry {
  command: string;
  path: string;
}

/** Every command run, for the panel. */
export const editLog = signal<EditLogEntry[]>([]);

export function resetFiles(): void {
  files.set({ ...SAMPLE_FILES });
  history.clear();
  editLog.set([]);
}

/**
 * Runs one text editor command from Claude's tool_use input. Throws, with a
 * message for Claude, when the command or its inputs are wrong.
 */
export function runTextEditor(input: Record<string, unknown>): string {
  const command = input['command'];
  if (typeof command !== 'string') {
    throw new Error('command is required');
  }
  const path = normalizePath(stringInput(input, 'path'));
  editLog.update((log) => [...log, { command, path: path || '.' }]);

  switch (command) {
    case 'view':
      return view(path, input['view_range']);
    case 'create':
      write(path, stringInput(input, 'file_text'));
      return `Created ${path}`;
    case 'str_replace': {
      const text = readFile(path);
      const oldStr = stringInput(input, 'old_str');
      const newStr = input['new_str'] === undefined ? '' : stringInput(input, 'new_str');
      const count = countOccurrences(text, oldStr);
      if (count === 0) {
        throw new Error(`old_str was not found in ${path}. It must match the file exactly, whitespace included.`);
      }
      if (count > 1) {
        throw new Error(`old_str occurs ${count} times in ${path}. Include more lines around it so it occurs once.`);
      }
      write(path, text.replace(oldStr, () => newStr));
      return `Replaced the text in ${path}`;
    }
    case 'insert': {
      const lines = readFile(path).split('\n');
      const line = input['insert_line'];
      if (typeof line !== 'number' || !Number.isInteger(line) || line < 0 || line > lines.length) {
        throw new Error(`insert_line must be a whole number from 0 to ${lines.length}`);
      }
      // text_editor_20250124 called it new_str.
      const text = stringInput(input, input['insert_text'] !== undefined ? 'insert_text' : 'new_str');
      lines.splice(line, 0, ...text.replace(/\n$/, '').split('\n'));
      write(path, lines.join('\n'));
      return `Inserted the text after line ${line} of ${path}`;
    }
    case 'undo_edit': {
      const past = history.get(path);
      if (!past?.length) {
        throw new Error(`${path} has no edit to undo`);
      }
      const previous = past.pop();
      files.update((all) => {
        const next = { ...all };
        if (previous === undefined) delete next[path];
        else next[path] = previous;
        return next;
      });
      return `Undid the last edit to ${path}`;
    }
    default:
      throw new Error(
        `Unknown command "${command}". Use view, create, str_replace, insert or undo_edit.`,
      );
  }
}

/**
 * Turns Claude's path into a key of `files`: "./src/a.py", "/src/a.py" and
 * "src/../src/a.py" are all "src/a.py". A path that climbs above the root is
 * refused: Claude's paths are untrusted, and a real implementation on disk
 * must confine them to its project folder the same way.
 */
export function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!parts.length) throw new Error(`${path} is outside the project folder`);
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join('/');
}

function view(path: string, range: unknown): string {
  const all = files();
  if (path in all) {
    const lines = all[path].split('\n');
    let start = 1;
    let end = lines.length;
    if (range !== undefined) {
      if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)) {
        throw new Error('view_range must be [start_line, end_line]; end_line -1 means the end');
      }
      start = range[0];
      end = range[1] === -1 ? lines.length : range[1];
      if (start < 1 || start > lines.length || end < start || end > lines.length) {
        throw new Error(`view_range is outside ${path}, which has ${lines.length} lines`);
      }
    }
    return lines
      .slice(start - 1, end)
      .map((line, i) => `${String(start + i).padStart(4)}\t${line}`)
      .join('\n');
  }
  const prefix = path ? `${path}/` : '';
  const inside = Object.keys(all).filter((name) => name.startsWith(prefix)).sort();
  if (!inside.length) {
    throw new Error(`${path || '.'} does not exist`);
  }
  return inside.join('\n');
}

function readFile(path: string): string {
  const text = files()[path];
  if (text === undefined) {
    throw new Error(`${path} does not exist. Use create to make it.`);
  }
  return text;
}

function write(path: string, text: string): void {
  if (!path) throw new Error('path must name a file');
  const past = history.get(path) ?? [];
  past.push(files()[path]);
  history.set(path, past);
  files.update((all) => ({ ...all, [path]: text }));
}

function stringInput(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== 'string') {
    throw new Error(`${key} is required and must be a string`);
  }
  return value;
}

function countOccurrences(text: string, part: string): number {
  if (!part) return 0;
  return text.split(part).length - 1;
}

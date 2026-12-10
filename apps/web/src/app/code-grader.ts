/**
 * Code grader: checks that an output is valid syntax for the format its test
 * case asks for. Each validator returns 10 if the text parses and 0 if not.
 * It says nothing about whether the code solves the task: the model grader
 * judges that.
 */

/** The formats a test case can ask for. */
export type OutputFormat = 'json' | 'javascript' | 'regex';

/** Like json.loads: any valid JSON value passes. */
export function validateJson(text: string): number {
  try {
    JSON.parse(text.trim());
    return 10;
  } catch {
    return 0;
  }
}

/**
 * Like ast.parse: `new Function(code)` parses the code as a function body and
 * throws a SyntaxError if it is invalid, but never runs it (the function is
 * not called). Module syntax (import/export) is not allowed in a function
 * body, so code that uses it scores 0.
 */
export function validateJavascript(text: string): number {
  try {
    new Function(text.trim());
    return 10;
  } catch (error) {
    if (error instanceof SyntaxError) return 0;
    throw error;
  }
}

/**
 * Like re.compile. Accepts a bare pattern (`^arn:aws:s3:::`) or a JavaScript
 * regex literal with optional flags (`/^arn:aws:s3:::/i`).
 */
export function validateRegex(text: string): number {
  const trimmed = text.trim();
  const literal = /^\/(.+)\/([a-z]*)$/s.exec(trimmed);
  try {
    if (literal) new RegExp(literal[1], literal[2]);
    else new RegExp(trimmed);
    return 10;
  } catch {
    return 0;
  }
}

/** Picks the validator for the test case's format. */
export function gradeSyntax(output: string, format: OutputFormat): number {
  if (format === 'json') return validateJson(output);
  if (format === 'javascript') return validateJavascript(output);
  return validateRegex(output);
}

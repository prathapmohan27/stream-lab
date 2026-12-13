/**
 * The tool-use loop. Some questions need several tool calls in a row ("What
 * day is 103 days from today?" needs today's date first, then date math), so
 * the app keeps going on its own: ask Claude, run the tools it asks for, send
 * the results, and repeat until Claude stops asking.
 */
import type { ApiMessage, ClaudeApi, ContentBlock, MessageResponse } from './claude-api';
import { ToolSchema, callTool, runTool } from './tool-functions';

/** Stops a loop where Claude keeps asking for tools forever. */
export const MAX_TOOL_ROUNDS = 10;

/** All the text blocks of a reply, joined by newlines; tool blocks skipped. */
export function textFromMessage(content: ContentBlock[]): string {
  return content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
}

/**
 * One tool_result block per tool_use block in the reply, each tagged with the
 * id of the call it answers. The blocks are found by type, not position. A
 * tool that throws still gets a result, with is_error and the message, so
 * Claude can retry with other arguments.
 */
export function runTools(content: ContentBlock[]): ContentBlock[] {
  const results: ContentBlock[] = [];
  for (const block of content) {
    if (block.type !== 'tool_use') continue;
    const run = runTool(() => callTool(block.name, block.input));
    results.push({
      type: 'tool_result',
      tool_use_id: block.id,
      content: 'output' in run ? run.output : run.error,
      is_error: 'error' in run,
    });
  }
  return results;
}

/**
 * The course's run_conversation:
 *
 *   while True:
 *       response = chat(messages, tools=...)
 *       add_assistant_message(messages, response)
 *       if response isn't asking for a tool: break
 *       add_user_message(messages, run_tools(response))
 *
 * `onUpdate` gets the history after every message added, so the caller can
 * show the loop as it runs. `send` asks Claude; by default it's
 * createMessage, and a caller can pass a streamed version. Resolves with the
 * full history and the reply that ended it.
 */
export async function runConversation(
  api: ClaudeApi,
  messages: ApiMessage[],
  tools: ToolSchema[],
  onUpdate: (messages: ApiMessage[]) => void = () => undefined,
  send: (history: ApiMessage[]) => Promise<MessageResponse> = (history) =>
    api.createMessage(history, tools),
): Promise<{ messages: ApiMessage[]; response: MessageResponse }> {
  let history = [...messages];
  for (let round = 0; ; round++) {
    const response = await send(history);
    // The full content, every block, not just the text.
    history = [...history, { role: 'assistant', content: response.content }];
    onUpdate(history);

    // A reply cut off at max_tokens can hold a tool_use whose input is
    // incomplete but still parses: never run that.
    if (
      response.stop_reason === 'max_tokens' &&
      response.content.some((block) => block.type === 'tool_use')
    ) {
      throw new Error('Claude hit max_tokens in the middle of a tool call; its input is incomplete');
    }
    // A server tool (like web search) can pause a long turn: send the
    // history back as it is and Claude carries on where it stopped.
    if (response.stop_reason === 'pause_turn') {
      if (round + 1 >= MAX_TOOL_ROUNDS) {
        throw new Error(`Claude was still working after ${MAX_TOOL_ROUNDS} rounds`);
      }
      continue;
    }
    if (response.stop_reason !== 'tool_use') {
      return { messages: history, response };
    }
    if (round + 1 >= MAX_TOOL_ROUNDS) {
      throw new Error(`Claude still wanted tools after ${MAX_TOOL_ROUNDS} rounds`);
    }
    history = [...history, { role: 'user', content: runTools(response.content) }];
    onUpdate(history);
  }
}

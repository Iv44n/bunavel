/** A tool the model asked to run, with the arguments it chose. */
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

/**
 * One turn of a conversation, in a provider-neutral shape. A model adapter translates these to
 * its provider's format (and back) in `ChatModel.stream()`.
 */
export type ChatMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string; isError: boolean };

/** A tool as the model sees it: a name, what it does, and a JSON Schema for its input. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** What a model streams back: pieces of text, and tool calls. */
export type ModelEvent = { type: 'text'; delta: string } | { type: 'tool_call'; call: ToolCall };

export interface ModelRequest {
  system: string;
  messages: readonly ChatMessage[];
  tools: readonly ToolSpec[];
  /** Aborts when the client disconnects: pass it to the provider's HTTP call. */
  signal: AbortSignal;
}

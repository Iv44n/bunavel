import type { ToolCall } from './chat-message.interface';

/** The Server-Sent Events a chat reply streams, in the order they can occur. */
export type ChatEvent =
  | { event: 'conversation'; data: { id: string } }
  | { event: 'delta'; data: { text: string } }
  | { event: 'tool_call'; data: ToolCall }
  | { event: 'tool_result'; data: { id: string; name: string; content: string; isError: boolean } }
  | { event: 'done'; data: { conversationId: string; steps: number } }
  | { event: 'error'; data: { message: string } };

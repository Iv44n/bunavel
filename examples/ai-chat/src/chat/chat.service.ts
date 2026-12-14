import { ConflictException, Injectable, inject } from 'bunavel';
import { z } from 'zod';
import { MAX_MESSAGES, MAX_STEPS, SYSTEM_PROMPT } from './chat.constants';
import { ConversationsStore } from './conversations.store';
import type { ChatEvent } from './interfaces/chat-event.interface';
import type { ChatMessage, ToolCall } from './interfaces/chat-message.interface';
import type { Conversation } from './interfaces/conversation.interface';
import { ChatModel } from './model/chat-model';
import { NoteTools } from './tools/note-tools';
import { onFinish } from './utils/on-finish';

/**
 * The agent loop. It streams the model's answer and, whenever the model asks for tools, runs
 * them, adds their results to the conversation and calls the model again, until the model
 * answers without a tool call or `MAX_STEPS` runs out.
 */
@Injectable()
export class ChatService {
  private readonly model = inject(ChatModel);
  private readonly tools = inject(NoteTools);
  private readonly conversations = inject(ConversationsStore);

  /**
   * Checks the conversation can take a turn (throwing a 409 when it can't), then returns the
   * reply's events. Runs before the stream starts, so the client gets an ordinary JSON error.
   */
  reply(
    userId: string,
    conversation: Conversation,
    message: string,
    signal: AbortSignal,
  ): AsyncIterableIterator<ChatEvent> {
    if (conversation.messages.length >= MAX_MESSAGES) {
      throw new ConflictException('This conversation is full; start a new one');
    }

    const unlock = this.conversations.lock(conversation);

    if (!unlock) throw new ConflictException('A reply to this conversation is in progress');

    return onFinish(this.run(userId, conversation, message, signal), unlock);
  }

  private async *run(
    userId: string,
    conversation: Conversation,
    message: string,
    signal: AbortSignal,
  ): AsyncGenerator<ChatEvent> {
    const { messages } = conversation;
    const tools = this.tools.all.map((tool) => tool.spec);

    messages.push({ role: 'user', content: message });
    yield { event: 'conversation', data: { id: conversation.id } };

    try {
      for (let step = 1; step <= MAX_STEPS; step++) {
        let text = '';
        let failed = false;
        const calls: ToolCall[] = [];

        try {
          for await (const event of this.model.stream({
            system: SYSTEM_PROMPT,
            messages,
            tools,
            signal,
          })) {
            if (event.type === 'text') {
              text += event.delta;
              yield { event: 'delta', data: { text: event.delta } };
            } else {
              calls.push(event.call);
              yield { event: 'tool_call', data: event.call };
            }
          }
        } catch (error) {
          failed = true;

          if (!signal.aborted) console.error('[chat] model call failed:', error);
        }

        // Cut off or failed: say so, and leave this step out of the conversation.
        if (signal.aborted) {
          yield { event: 'error', data: { message: 'The reply took too long and was stopped' } };

          return;
        }

        if (failed) {
          yield { event: 'error', data: { message: 'The model failed; try again' } };

          return;
        }

        messages.push({ role: 'assistant', content: text, toolCalls: calls });

        if (calls.length === 0) {
          yield { event: 'done', data: { conversationId: conversation.id, steps: step } };

          return;
        }

        for (const call of calls) {
          const result = this.runTool(userId, call);

          messages.push({ role: 'tool', toolCallId: call.id, name: call.name, ...result });
          yield { event: 'tool_result', data: { id: call.id, name: call.name, ...result } };
        }
      }

      yield { event: 'error', data: { message: `Stopped after ${MAX_STEPS} model calls` } };
    } finally {
      // A client that leaves mid-reply can leave tool calls unanswered; providers refuse a
      // history like that, so answer them before the next turn.
      closeOpenCalls(messages);
    }
  }

  /** Runs one tool call. Failures go back to the model as an error result it can react to. */
  private runTool(userId: string, call: ToolCall): { content: string; isError: boolean } {
    const tool = this.tools.find(call.name);

    if (!tool) return { content: `Unknown tool: ${call.name}`, isError: true };

    try {
      return { content: JSON.stringify(tool.execute(userId, call.input)), isError: false };
    } catch (error) {
      const content =
        error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message;

      return { content, isError: true };
    }
  }
}

function closeOpenCalls(messages: ChatMessage[]): void {
  const index = messages.findLastIndex((m) => m.role === 'assistant');
  const assistant = messages[index];

  if (assistant?.role !== 'assistant') return;

  const answered = new Set(
    messages.slice(index + 1).flatMap((m) => (m.role === 'tool' ? [m.toolCallId] : [])),
  );

  for (const call of assistant.toolCalls) {
    if (answered.has(call.id)) continue;

    messages.push({
      role: 'tool',
      toolCallId: call.id,
      name: call.name,
      content: 'Cancelled',
      isError: true,
    });
  }
}

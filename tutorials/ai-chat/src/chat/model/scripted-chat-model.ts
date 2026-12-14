import { Injectable } from 'bunavel';
import type { ChatMessage, ModelEvent, ModelRequest } from '../interfaces/chat-message.interface';
import { ChatModel } from './chat-model';

type ToolMessage = Extract<ChatMessage, { role: 'tool' }>;

const REMEMBER = /^(?:please\s+)?remember(?:\s+that)?[:,]?\s+(.+)$/is;

/**
 * A deterministic stand-in for a language model, so the app runs and tests without an API key.
 * It follows a fixed script (search, read the best match, answer; or save a note when asked to
 * remember something) and streams its text word by word, as a real model streams tokens.
 */
@Injectable()
export class ScriptedChatModel extends ChatModel {
  /** ms between words; 0 in tests. */
  private readonly delay = Number(process.env.CHAT_WORD_DELAY_MS ?? 30);

  async *stream({ messages, signal }: ModelRequest): AsyncIterable<ModelEvent> {
    const last = messages.at(-1);

    if (last?.role === 'user') yield* this.firstMove(last.content, signal);
    else if (last?.role === 'tool') yield* this.afterTool(last, signal);
  }

  private async *firstMove(text: string, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const remember = REMEMBER.exec(text.trim());

    if (remember?.[1]) {
      const body = remember[1].trim();
      const title = body.split(/\s+/).slice(0, 6).join(' ');

      yield toolCall('create_note', { title, body });

      return;
    }

    yield* this.say('Let me check your notes. ', signal);
    yield toolCall('search_notes', { query: text });
  }

  private async *afterTool(result: ToolMessage, signal: AbortSignal): AsyncIterable<ModelEvent> {
    if (result.isError) {
      yield* this.say(`Sorry, that didn't work: ${result.content}`, signal);

      return;
    }

    const output: unknown = JSON.parse(result.content);

    if (result.name === 'search_notes' && Array.isArray(output)) {
      const [best] = output as { id: string; title: string }[];

      if (!best) {
        yield* this.say("I couldn't find anything about that in your notes.", signal);

        return;
      }

      yield toolCall('read_note', { id: best.id });
    } else if (result.name === 'read_note') {
      const note = output as { title: string; body: string };

      yield* this.say(`According to your note "${note.title}": ${note.body}`, signal);
    } else if (result.name === 'create_note') {
      const note = output as { title: string };

      yield* this.say(`Done. I saved a note titled "${note.title}".`, signal);
    }
  }

  private async *say(text: string, signal: AbortSignal): AsyncIterable<ModelEvent> {
    for (const word of text.split(/(?<= )/)) {
      if (signal.aborted) return;

      if (this.delay > 0) await Bun.sleep(this.delay);

      yield { type: 'text', delta: word };
    }
  }
}

function toolCall(name: string, input: unknown): ModelEvent {
  return { type: 'tool_call', call: { id: `call_${crypto.randomUUID()}`, name, input } };
}

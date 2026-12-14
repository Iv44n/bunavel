import type { ModelEvent, ModelRequest } from '../interfaces/chat-message.interface';

/**
 * The language model behind the chat, and the DI token it is injected under. The app ships
 * `ScriptedChatModel`, which needs no API key. A real provider is one more subclass: send
 * `request.system`, `request.messages` and `request.tools` in the provider's format with
 * streaming on, pass `request.signal` along, and yield a `text` event per text delta and a
 * `tool_call` event per finished tool call. Then bind it in `ChatModule`.
 */
export abstract class ChatModel {
  abstract stream(request: ModelRequest): AsyncIterable<ModelEvent>;
}

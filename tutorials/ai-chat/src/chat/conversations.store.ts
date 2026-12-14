import { Injectable } from 'bunavel';
import { MAX_CONVERSATIONS } from './chat.constants';
import type { Conversation } from './interfaces/conversation.interface';

/** Conversations in memory, each owned by one user. Swap for a database table in production. */
@Injectable()
export class ConversationsStore {
  private readonly conversations = new Map<string, Conversation>();
  /** Conversations with a reply in progress. */
  private readonly busy = new Set<string>();

  /** Starts a conversation; past `MAX_CONVERSATIONS`, the user's oldest one is dropped. */
  start(ownerId: string): Conversation {
    const owned = this.list(ownerId);
    const excess = Math.max(0, owned.length - MAX_CONVERSATIONS + 1);

    for (const old of owned.slice(0, excess)) {
      if (!this.busy.has(old.id)) this.conversations.delete(old.id);
    }

    const conversation = {
      id: crypto.randomUUID(),
      ownerId,
      createdAt: new Date().toISOString(),
      messages: [],
    };

    this.conversations.set(conversation.id, conversation);

    return conversation;
  }

  /** The conversation, if it exists and belongs to `ownerId`. */
  find(ownerId: string, id: string): Conversation | undefined {
    const conversation = this.conversations.get(id);

    return conversation?.ownerId === ownerId ? conversation : undefined;
  }

  /** The user's conversations, oldest first (a Map keeps insertion order). */
  list(ownerId: string): Conversation[] {
    return [...this.conversations.values()].filter((c) => c.ownerId === ownerId);
  }

  /**
   * Marks a reply as in progress. Returns the function that ends it, or undefined when the
   * conversation already has one: two replies at once would interleave their messages.
   */
  lock(conversation: Conversation): (() => void) | undefined {
    if (this.busy.has(conversation.id)) return undefined;

    this.busy.add(conversation.id);

    return () => this.busy.delete(conversation.id);
  }
}

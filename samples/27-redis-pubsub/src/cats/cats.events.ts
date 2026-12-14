import type { Cat } from './interfaces/cat.interface';

// Channels are prefixed with the app's name, so apps sharing a Redis don't hear each other.
export const CAT_CREATED = 'sample-27:cats:created';
export const CAT_DELETED = 'sample-27:cats:deleted';

export type CatCreatedEvent = Cat;
export interface CatDeletedEvent {
  id: number;
}

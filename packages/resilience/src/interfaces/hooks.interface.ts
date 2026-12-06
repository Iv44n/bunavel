import type { ResilienceEvent } from '../resilience.types';

export interface Hooks {
  emit(event: ResilienceEvent): void;
  now(): number;
}

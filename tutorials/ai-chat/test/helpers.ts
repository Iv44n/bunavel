import { Test, type TestingModule } from 'bunavel/testing';
import { AppModule } from '../src/app.module';

export const ADA = { authorization: 'Bearer test-token-ada-0123456789abcdef' };
export const GRACE = { authorization: 'Bearer test-token-grace-0123456789abcdef' };

const testEnv = {
  API_TOKENS: 'test-token-ada-0123456789abcdef:ada,test-token-grace-0123456789abcdef:grace',
  CHAT_WORD_DELAY_MS: '0',
};

/** Sets the test env, and returns a function that puts the previous values back. */
export function useTestEnv(): () => void {
  const previous = Object.fromEntries(Object.keys(testEnv).map((key) => [key, process.env[key]]));

  Object.assign(process.env, testEnv);

  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

export const compileApp = (): Promise<TestingModule> =>
  Test.createTestingModule(AppModule).compile();

export interface SseEvent {
  event: string;
  data: unknown;
}

/** The reply's text: every `delta` event joined. */
export const answerOf = (events: SseEvent[]): string =>
  events
    .filter((e) => e.event === 'delta')
    .map((e) => (e.data as { text: string }).text)
    .join('');

/** Splits a finished event stream into its events (comments dropped, data parsed as JSON). */
export function parseSse(text: string): SseEvent[] {
  return text
    .split('\n\n')
    .map((block) => {
      const lines = block.split('\n');
      const event = lines.find((l) => l.startsWith('event: '))?.slice(7);
      const data = lines.find((l) => l.startsWith('data: '))?.slice(6);

      return event && data ? { event, data: JSON.parse(data) as unknown } : undefined;
    })
    .filter((e): e is SseEvent => e !== undefined);
}

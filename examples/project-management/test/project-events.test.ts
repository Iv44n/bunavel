import { describe, expect, test } from 'bun:test';
import { ProjectEvents } from '../src/events/project-events.service';

// No database needed: these always run.
describe('ProjectEvents (unit)', () => {
  test('a subscriber gets its own project’s events, in order', async () => {
    const events = new ProjectEvents();
    const abort = new AbortController();
    const stream = events.subscribe(1, abort.signal);
    const first = stream.next();

    expect(events.subscriberCount(1)).toBe(1);
    events.publish(2, 'task.created', { id: 'other project' });
    events.publish(1, 'task.created', { id: 'a' });
    events.publish(1, 'task.updated', { id: 'a' });

    expect((await first).value).toMatchObject({ type: 'task.created', projectId: 1 });
    expect((await stream.next()).value).toMatchObject({ type: 'task.updated' });
    abort.abort();
  });

  test('aborting ends the stream, even while it waits, and unsubscribes', async () => {
    const events = new ProjectEvents();
    const abort = new AbortController();
    const stream = events.subscribe(1, abort.signal);
    const waiting = stream.next();

    abort.abort();

    expect(await waiting).toEqual({ value: undefined, done: true });
    expect(events.subscriberCount(1)).toBe(0);
  });
});

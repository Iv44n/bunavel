import { describe, expect, test } from 'bun:test';
import { EventEmitter, EventsModule } from 'bunavel/events';
import { Test } from 'bunavel/testing';
import { AuditListener } from '../src/audit/audit.listener';

describe('AuditListener (unit)', () => {
  test('cat.** matches any depth, cat.* exactly one segment', async () => {
    await using app = await Test.createTestingModule({
      imports: [EventsModule.forRoot()],
      providers: [AuditListener],
    }).compile();
    await app.init();
    const events = app.get(EventEmitter);
    const audit = app.get(AuditListener);
    const cat = { id: 7, name: 'Tom' };

    events.emit('cat.created', cat);
    events.emit('cat.vet.checkup', { cat, vet: 'Dr. Lee' });
    // A name nobody registered still works, with an untyped payload.
    events.emit('cat.toy.ball.lost', { cat });
    events.emit('dog.created', { id: 1 });

    // Both listeners match cat.created; only cat.** matches the deeper names.
    expect(events.listenerCount('cat.created')).toBe(2);
    expect(events.listenerCount('cat.toy.ball.lost')).toBe(1);
    expect(events.listenerCount('dog.created')).toBe(0);

    await events.idle();
    expect(audit.entries.map((e) => e.event)).toEqual([
      'cat.created',
      'cat.vet.checkup',
      'cat.toy.ball.lost',
    ]);
    expect(audit.counts).toEqual({ 'cat.created': 1 });
  });
});

import { describe, expect, test } from 'bun:test';
import { Test } from 'bunavel/testing';
import { ActivityService } from '../src/activity/activity.service';
import { CAT_CREATED, CAT_DELETED } from '../src/cats/cats.events';

// No Redis: the listener methods are plain methods, so call them directly.
describe('ActivityService (unit)', () => {
  test('records events newest first', async () => {
    await using app = await Test.createTestingModule({ providers: [ActivityService] }).compile();
    const activity = app.get(ActivityService);

    activity.onCreated({ id: 1, name: 'Tom', age: 3 }, CAT_CREATED);
    activity.onDeleted({ id: 1 }, CAT_DELETED);
    expect(activity.latest()).toEqual([
      { message: 'cat #1 left', channel: CAT_DELETED },
      { message: 'Tom (#1) arrived', channel: CAT_CREATED },
    ]);
  });
});

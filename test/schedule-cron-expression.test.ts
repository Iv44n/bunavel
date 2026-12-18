import { afterEach, describe, expect, test } from 'bun:test';
import { Bunavel, Module, type Application } from 'bunavel';
import { Cron, CronExpression, ScheduleModule, SchedulerRegistry } from 'bunavel/schedule';

const apps: Application[] = [];

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

/** The next `count` fire times after `from`, in UTC. */
function nextRuns(expression: string, from: string, count: number): string[] {
  const runs: string[] = [];
  let at = Date.parse(from);

  for (let i = 0; i < count; i++) {
    const next = Bun.cron.parse(expression, at, { tz: 'UTC' })!;

    runs.push(next.toISOString());
    at = next.getTime();
  }

  return runs;
}

describe('CronExpression', () => {
  test('every entry is a 5-field expression that parses and fires', () => {
    for (const [name, expression] of Object.entries(CronExpression)) {
      expect(expression.split(' '), name).toHaveLength(5);
      expect(Bun.cron.parse(expression, Date.now(), { tz: 'UTC' }), name).toBeInstanceOf(Date);
    }
  });

  // 2026-01-01 is a Thursday.
  test.each([
    [
      'EVERY_5_MINUTES',
      ['2026-01-01T00:05:00.000Z', '2026-01-01T00:10:00.000Z', '2026-01-01T00:15:00.000Z'],
    ],
    [
      'EVERY_7_HOURS',
      [
        '2026-01-01T07:00:00.000Z',
        '2026-01-01T14:00:00.000Z',
        '2026-01-01T21:00:00.000Z',
        '2026-01-02T00:00:00.000Z',
      ],
    ],
    [
      'EVERY_DAY_AT_NOON',
      ['2026-01-01T12:00:00.000Z', '2026-01-02T12:00:00.000Z', '2026-01-03T12:00:00.000Z'],
    ],
    [
      'EVERY_WEEKEND',
      ['2026-01-03T00:00:00.000Z', '2026-01-04T00:00:00.000Z', '2026-01-10T00:00:00.000Z'],
    ],
    [
      'EVERY_2ND_HOUR_FROM_1AM_THROUGH_11PM',
      ['2026-01-01T01:00:00.000Z', '2026-01-01T03:00:00.000Z', '2026-01-01T05:00:00.000Z'],
    ],
    [
      'EVERY_QUARTER',
      ['2026-04-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'],
    ],
    [
      'EVERY_YEAR',
      ['2027-01-01T00:00:00.000Z', '2028-01-01T00:00:00.000Z', '2029-01-01T00:00:00.000Z'],
    ],
    [
      'MONDAY_TO_FRIDAY_AT_09_30AM',
      ['2026-01-01T09:30:00.000Z', '2026-01-02T09:30:00.000Z', '2026-01-05T09:30:00.000Z'],
    ],
  ] as const)('%s fires when its name says', (name, expected) => {
    expect(nextRuns(CronExpression[name], '2026-01-01T00:00:00.000Z', expected.length)).toEqual([
      ...expected,
    ]);
  });

  test('every entry that names a time of day fires at that time', () => {
    const hour = (h: string): number => {
      if (h === 'MIDNIGHT') return 0;

      if (h === 'NOON') return 12;

      const [, n, ampm] = /^(\d+)(AM|PM)$/.exec(h)!;

      return (Number(n) % 12) + (ampm === 'PM' ? 12 : 0);
    };

    const days = {
      EVERY_DAY: '* * *',
      MONDAY_TO_FRIDAY: '* * 1-5',
      EVERY_1ST_DAY_OF_MONTH: '1 * *',
    };
    let checked = 0;

    for (const [name, expression] of Object.entries(CronExpression)) {
      const at =
        /^(EVERY_DAY|MONDAY_TO_FRIDAY|EVERY_1ST_DAY_OF_MONTH)_AT_(?:(\d+)_(\d+)(AM|PM)|(\d+(?:AM|PM)|NOON|MIDNIGHT))$/.exec(
          name,
        );

      if (!at) continue;

      const [, when, h, m, ampm, whole] = at;
      const expected = whole
        ? `0 ${hour(whole)} ${days[when as keyof typeof days]}`
        : `${Number(m)} ${hour(`${h}${ampm}`)} ${days[when as keyof typeof days]}`;

      expect<string>(expression, name).toBe(expected);
      checked++;
    }

    expect(checked).toBe(51);
  });

  test('every EVERY_N_MINUTES and EVERY_N_HOURS entry steps by N', () => {
    let checked = 0;

    for (const [name, expression] of Object.entries(CronExpression)) {
      const every = /^EVERY_(\d+)_(MINUTES|HOURS)$/.exec(name);

      if (!every) continue;

      const [, n, unit] = every;

      expect<string>(expression, name).toBe(
        unit === 'MINUTES' ? `*/${n} * * * *` : `0 */${n} * * *`,
      );
      checked++;
    }

    expect(checked).toBe(14);
  });

  test('a "between" entry runs every half hour through the last hour it names', () => {
    const runs = nextRuns(
      CronExpression.EVERY_30_MINUTES_BETWEEN_9AM_AND_5PM,
      '2026-01-01T16:45:00.000Z',
      3,
    );

    expect(runs).toEqual([
      '2026-01-01T17:00:00.000Z',
      '2026-01-01T17:30:00.000Z',
      '2026-01-02T09:00:00.000Z',
    ]);
  });

  test('works with @Cron() and addCron()', async () => {
    class Reports {
      @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, { name: 'nightly' })
      nightly() {}
    }
    @Module({ imports: [ScheduleModule.forRoot()], providers: [Reports] })
    class M {}

    const app = await Bunavel.create(M);

    apps.push(app);
    await app.init();
    const registry = app.get(SchedulerRegistry);

    expect(registry.get('nightly').schedule).toBe('0 0 * * *');
    expect(registry.get('nightly').active).toBe(true);

    const job = registry.addCron('hourly', CronExpression.EVERY_HOUR, () => {});

    expect(job.schedule).toBe('0 * * * *');
  });

  test('the type takes only its own values', () => {
    const ok: CronExpression = CronExpression.EVERY_WEEK;
    // @ts-expect-error: a string that isn't one of its values
    const notOne: CronExpression = '0 0 * * 0 ';

    expect([ok, notOne]).toHaveLength(2);
  });
});

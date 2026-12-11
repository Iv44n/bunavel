// One call's abort state: the base signal, framework aborts, and the signal built from them.
import { describe, expect, test } from 'bun:test';
import { CallAbort, HELD_WORK_CAP, heldWorkCap } from '../packages/core/src/call/call-abort';

describe('CallAbort', () => {
  test('aborted and throwIfAborted follow the base signal without building a signal', () => {
    const base = new AbortController();
    const call = new CallAbort(base.signal);

    expect(call.aborted).toBe(false);
    base.abort(new Error('client left'));
    expect(call.aborted).toBe(true);
    expect(() => call.throwIfAborted()).toThrow('client left');
  });

  test('the first abort keeps its reason, whichever source it came from', () => {
    const base = new AbortController();
    const call = new CallAbort(base.signal);
    const signal = call.signal;

    base.abort('base first');
    call.abort('then mine');
    expect(signal.reason).toBe('base first');
    expect(call.reason).toBe('base first');

    const other = new AbortController();
    const mine = new CallAbort(other.signal);

    mine.abort('mine first');
    other.abort('base later');
    expect(mine.signal.reason).toBe('mine first');
    expect(mine.reason).toBe('mine first');
  });

  test('a signal read before the abort aborts with it; one read after is aborted already', () => {
    const early = new CallAbort(undefined);
    const signal = early.signal;
    let fired = 0;

    signal.addEventListener('abort', () => fired++);
    early.abort('timeout');
    expect(fired).toBe(1);
    expect(signal.reason).toBe('timeout');

    const base = new AbortController();

    base.abort('gone');
    const late = new CallAbort(base.signal);

    expect(late.signal.aborted).toBe(true);
    expect(late.signal.reason).toBe('gone');
  });

  test('signals of calls on a long-lived base are not kept alive by it', () => {
    const base = new AbortController();
    const before = process.memoryUsage().heapUsed;

    for (let i = 0; i < 100_000; i++) void new CallAbort(base.signal).signal;

    Bun.gc(true);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(8 * 1024 * 1024);
  });
});

test("waitHeld's cap timer doesn't keep the process alive", async () => {
  const script =
    `import { CallAbort, waitHeld } from '${import.meta.dir}/../packages/core/src/call/call-abort';` +
    'const call = new CallAbort(undefined);' +
    'call.hold(new Promise(() => {}));' +
    'void waitHeld(call, 60_000);';
  const started = performance.now();
  const proc = Bun.spawn(['bun', '-e', script], { cwd: `${import.meta.dir}/..` });

  expect(await proc.exited).toBe(0);
  expect(performance.now() - started).toBeLessThan(5_000);
});

test('held work always has a cap: a positive timeout, else HELD_WORK_CAP', () => {
  expect(heldWorkCap(250)).toBe(250);

  for (const t of [0, -1, Infinity, NaN, 2 ** 31]) expect(heldWorkCap(t)).toBe(HELD_WORK_CAP);
});

test('hold() counts what is still running: settled() re-arms, nothing chains', async () => {
  const call = new CallAbort(undefined);

  expect(call.settled()).toBeUndefined();

  for (let round = 0; round < 3; round++) {
    const releases: Array<() => void> = [];

    for (let i = 0; i < 100; i++) call.hold(new Promise<void>((r) => releases.push(r)));

    const settled = call.settled()!;

    expect(call.settled()).toBe(settled); // one deferred, not one per hold
    let done = false;

    void settled.then(() => (done = true));

    for (const release of releases.slice(1)) release();

    await Bun.sleep(1);
    expect(done).toBe(false);
    releases[0]!();
    await settled;
    expect(call.settled()).toBeUndefined();
  }
});

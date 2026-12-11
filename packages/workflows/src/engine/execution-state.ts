import { AsyncLocalStorage } from 'node:async_hooks';
import { WorkflowDefinitionError, WorkflowError, WorkflowNonDeterminismError } from '../errors';
import { isDefinitionError, journalKey, newEntry, outsideCtx } from './journal-key';
import type { CompensationContext } from '../interfaces/step-options.interface';
import type {
  InstanceRecord,
  JournalKind,
  JournalRecord,
  KeyedWait,
} from '../interfaces/records.interface';
import type { ResolvedRetry } from '../interfaces/resolved-options.interface';
import { never } from '../utils/timers';
import type { RegisteredWorkflow } from '../workflow.registry';
import type { EngineHost } from './engine-host.interface';

/** Marks the step function in progress, so `ctx` calls from inside one are refused. */
export const insideStep = new AsyncLocalStorage<string>();

/** What an operation's async part returns: a value, an error for the workflow, or a halt. */
export type OpResult<T> = { value: T } | { error: unknown } | typeof HALT;
export const HALT = Symbol('halt');

/** @internal A completed step's undo, registered as the step resolves (live or on replay). */
export interface Compensation {
  name: string;
  /** When the step completed (its journal time): compensations run newest first. */
  at: number;
  seq: number;
  result: unknown;
  fn: (result: any, ctx: CompensationContext) => unknown;
  retry: ResolvedRetry;
}

/**
 * @internal The state of one execution of an instance. Journal entries are keyed by kind and
 * name (names are unique within a run), so operations that settle in a different order on a
 * replay (`Promise.all` over branches of several steps) still find their own entries. It also
 * tracks what the instance waits on, and tells when the run can go no further (every
 * operation either answered from the journal or halted).
 */
export class ExecutionState {
  readonly id: string;
  /** The execution's lease token: every write is fenced by it. */
  readonly token: string;
  readonly journal: Map<string, JournalRecord>;
  /** May have waits rows: only a suspension with keyed waits writes them (with their entries). */
  readonly waitsRows: boolean;
  private readonly visited = new Set<string>();
  private readonly autoNames = new Map<string, number>();
  private readonly childIds = new Map<string, number>();
  /** Informational position of the next operation. */
  seq = 0;
  nowCount = 0;
  inflight = 0;
  opCount = 0;
  halted = false;
  /** Set when something asked the instance to suspend; `wakeAt` is the earliest timer. */
  suspend: { wakeAt: number | undefined } | undefined;
  /** Ends the run without compensation: non-determinism, misuse, invalid options. */
  fatal: Error | undefined;
  /** The store failed under an operation: the execution is abandoned and retried later. */
  crash: unknown;
  /** Entries written with the suspension (pending sleeps and waits). */
  readonly pending: JournalRecord[] = [];
  private readonly nowValues: JournalRecord[] = [];
  readonly keyedWaits: KeyedWait[] = [];
  readonly compensations: Compensation[] = [];
  customStatus: { value: unknown } | undefined;
  /** Called once nothing more can happen (all halted, nothing in flight). */
  onQuiet: (() => void) | undefined;
  /** Called when a fenced write found the lease gone. */
  onLeaseLost: (() => void) | undefined;
  private idleWaiters: Array<() => void> = [];

  constructor(
    readonly host: EngineHost,
    readonly record: InstanceRecord,
    readonly def: RegisteredWorkflow,
    entries: JournalRecord[],
    readonly mode: 'live' | 'unwind',
    readonly signal: AbortSignal,
  ) {
    this.id = record.id;
    this.token = record.lockedBy ?? '';
    this.journal = new Map(entries.map((e) => [journalKey(e.kind, e.name), e]));
    this.waitsRows = entries.some((e) => e.kind === 'signal' || e.kind === 'any');
  }

  now(): number {
    return this.host.clock.now();
  }

  /**
   * No operation may go on: the store failed, the run was aborted, or the execution ended.
   * (A suspend request halts only the operation that made it, and a fatal error lets journaled
   * answers resolve: sibling branches go on until the whole run is quiet.)
   */
  get blocked(): boolean {
    return this.crash !== undefined || this.signal.aborted || this.closed;
  }

  /**
   * Set when the execution's outcome is decided. A claim after that comes from run() code that
   * awaited something outside ctx: it is refused (nothing runs outside the lease) and logged.
   */
  closed = false;
  /** The outcome was saved: the lease is gone by design, not lost. */
  released = false;
  /** The closed-run warning was given, or isn't due (run() threw). */
  warnedClosed = false;
  /** The latest commit point: its journal time, and how many compensations were registered then. */
  commit: { at: number; index: number } | undefined;

  /** run() settled: journaled answers still resolve (branches replay), nothing new runs. */
  draining = false;

  /** Refuse `ctx` use inside a step function (it would journal in the step's place). */
  guard(op: string): void {
    const step = insideStep.getStore();

    if (step !== undefined)
      throw new WorkflowDefinitionError(
        `ctx.${op}() was called inside step "${step}": call it from run(), never from a step function`,
      );
  }

  /** A journal name for an unnamed operation: `base`, then `base#2`, `base#3`... */
  autoName(base: string): string {
    const n = (this.autoNames.get(base) ?? 0) + 1;

    this.autoNames.set(base, n);

    return n === 1 ? base : `${base}#${n}`;
  }

  /** The n-th use of an implicit child id base in this run (1 for the first). */
  childOccurrence(base: string): number {
    const n = (this.childIds.get(base) ?? 0) + 1;

    this.childIds.set(base, n);

    return n;
  }

  /**
   * Take a durable operation's name and find its journal entry. Returns undefined (the caller
   * halts) when the run can't take new operations, when the name was used already in this run
   * (`unique`), or when the journal holds the name under another kind: the code changed
   * without a new version.
   */
  claim(
    kind: JournalKind,
    name: string,
    unique = true,
  ): { seq: number; entry: JournalRecord | undefined } | undefined {
    // Stopped (aborted, store failure): quietly. Ended: run() awaited something outside ctx.
    if (this.crash !== undefined || this.signal.aborted) return undefined;

    if (this.closed) {
      if (!this.warnedClosed)
        this.host.options.logger.warn(outsideCtx(this.def.name, this.id, kind, name));

      this.warnedClosed = true;

      return undefined;
    }

    const key = journalKey(kind, name);

    if (unique && this.visited.has(key)) {
      this.fatal = new WorkflowDefinitionError(
        `workflow "${this.def.name}" uses the name "${name}" twice: step, wait and child names must be unique within an instance`,
      );

      return undefined;
    }

    this.visited.add(key);
    const entry = this.journal.get(key);

    if (entry && entry.kind !== kind) {
      this.fatal = new WorkflowNonDeterminismError(
        `workflow "${this.def.name}" v${this.def.version}, instance "${this.id}": the journal has ${entry.kind} "${name}", but the code now asks for ${kind} "${name}". Renaming, removing or reordering steps needs a new version`,
      );

      return undefined;
    }

    if ((this.draining || this.fatal) && (!entry || entry.state === 'pending')) return undefined;

    return { seq: this.seq++, entry };
  }

  /** Journal entries (steps, waits, children) this run never asked for. */
  unvisited(): JournalRecord[] {
    return [...this.journal.entries()]
      .filter(([key, e]) => e.kind !== 'now' && e.kind !== 'compensation' && !this.visited.has(key))
      .map(([, e]) => e);
  }

  /** Halt the calling operation: its promise never settles, and the run may now be quiet. */
  halt<T>(): Promise<T> {
    this.halted = true;
    this.checkQuiet();

    return never<T>();
  }

  /** Ask to suspend; `wakeAt` (if any) is when a timer of the instance comes due. */
  suspendUntil(wakeAt: number | undefined): void {
    const current = this.suspend?.wakeAt;
    const next =
      wakeAt === undefined ? current : current === undefined ? wakeAt : Math.min(current, wakeAt);

    this.suspend = { wakeAt: this.suspend === undefined ? wakeAt : next };
  }

  /**
   * Run an operation's async part, counted in flight. A definition error (bad options, a
   * throwing backoff) fails the instance; anything else is a store failure, retried later.
   */
  async track<T>(work: () => Promise<OpResult<T>>): Promise<T> {
    this.inflight++;
    this.opCount++;
    let result: OpResult<T>;

    try {
      result = await work();
    } catch (error) {
      if (isDefinitionError(error))
        this.fatal ??=
          error instanceof WorkflowError
            ? error
            : new WorkflowDefinitionError((error as Error).message, { cause: error });
      else this.crash ??= error;

      result = HALT;
    } finally {
      this.inflight--;

      if (this.inflight === 0) this.settleIdle();
    }

    if (result === HALT) return this.halt<T>();

    if ('error' in result) throw result.error;

    return result.value;
  }

  /**
   * Write entries (with any `now()` values taken since the last write), fenced by the lease.
   * Resolves them as journaled (another execution's earlier `done` wins), or HALT when the
   * lease is gone.
   */
  async persist(entries: JournalRecord[]): Promise<JournalRecord[] | typeof HALT> {
    const nows = this.nowValues.splice(0);
    const stored = await this.host.store.journal.write(this.id, this.token, [...nows, ...entries]);

    if (stored === undefined) {
      this.onLeaseLost?.();

      return HALT;
    }

    return stored.slice(nows.length);
  }

  /** Keep a `now()` value for the next write. */
  rememberNow = (entry: JournalRecord): void => void this.nowValues.push(entry);
  /** `now()` values not written yet (they go with the suspension). */
  takeNowValues = (): JournalRecord[] => this.nowValues.splice(0);

  /**
   * Resolves once the run can go no further: nothing in flight and a macrotask passed with no
   * new operation (journaled answers resolve in microtasks, so every branch has replayed).
   */
  async waitQuiet(): Promise<void> {
    for (;;) {
      await this.idle();
      const ops = this.opCount;
      const seq = this.seq;

      await new Promise<void>((resolve) => setImmediate(resolve));

      if (this.inflight === 0 && ops === this.opCount && seq === this.seq) return;
    }
  }

  /** Resolves when nothing is in flight. */
  idle(): Promise<void> {
    if (this.inflight === 0) return Promise.resolve();

    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private settleIdle(): void {
    const waiters = this.idleWaiters;

    this.idleWaiters = [];

    for (const w of waiters) w();

    this.checkQuiet();
  }

  /**
   * Quiet: something halted, nothing is in flight, and a macrotask passed with no new
   * operation (so code resumed by journaled answers has run as far as it can).
   */
  checkQuiet(): void {
    if (!this.halted || this.inflight > 0 || !this.onQuiet) return;

    const ops = this.opCount;
    const seq = this.seq;

    setImmediate(() => {
      if (this.inflight > 0 || this.opCount !== ops || this.seq !== seq) return this.checkQuiet();

      const done = this.onQuiet;

      this.onQuiet = undefined;
      done?.();
    });
  }

  /** A journal entry stamped now. */
  entry(
    seq: number,
    kind: JournalKind,
    name: string,
    state: JournalRecord['state'],
    extra: Partial<JournalRecord> = {},
  ): JournalRecord {
    return newEntry(this.now(), seq, kind, name, state, extra);
  }
}

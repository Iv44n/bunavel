import { runDetached } from '@bunavel/core/internal';
import type { CollapseRun, HeldEntry } from '../interfaces/collapse-run.interface';
import type { CollapseTiming, ResolvedCollapse } from '../interfaces/span-collapse.interface';
import type { SpanData } from '../interfaces/span-data.interface';
import { COLLAPSE_LIMITS, COLLAPSE_TIMING } from '../telemetry.constants';
import { isReferenced, trackLive, trackPropagation, untrackLive } from '../trace/propagated';
import type { Span } from '../trace/span';
import { collapseKey } from '../utils/collapse-key';
import { countInRun as count, foldInto, newRun, resetFold, resetRun } from '../utils/collapse-run';
import { keepsWhole } from '../utils/fold-guard';
import { RecentEnds } from '../utils/recent-ends';
import { summarySpan } from '../utils/summary-span';
import { CollapseOutbox } from './collapse-outbox';

export type { CollapseTiming };

const ms = (n: number): number => n * 1e6;

/**
 * Folds runs of identical siblings (same parent, name, kind and key attributes) before the
 * batch processor: the first `keep` go on whole, the rest fold into one summary span. What is
 * never folded is keepsWhole()'s call. A candidate is held `graceMs` first, so a child started
 * after it ended still keeps it whole. A summary goes out after the parent ends (and the hold),
 * when the run idles (`idleMs`), ages (`maxAgeMs`) or fills (`maxFolded`), and on flush.
 */
export class CollapseSpanProcessor {
  /** Open runs: by parent span id, then by key. */
  private readonly runs = new Map<string, Map<string, CollapseRun>>();
  /** Parents that ended (on the clock then): their runs close after the grace. */
  private readonly ended = new Map<string, number>();
  private tracked = 0;
  /** Candidates held across all runs, oldest first (a Set keeps insertion order). */
  private readonly held = new Set<HeldEntry>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly timing: CollapseTiming;
  /** Spans folded into a summary (not exported themselves). */
  collapsed = 0;
  /** Spans not considered for collapsing because `maxRuns` runs were open. */
  runsFull = 0;
  /** Candidates settled before their grace was out, because a hold cap was reached. */
  graceCut = 0;
  /** Shut down: spans pass straight through (the processor after it is flushing). */
  private closed = false;
  /** Stops formatTraceparent() noting contexts for this stage. */
  private readonly releaseTracking: () => void;
  /** What the next processor had no room for yet: Telemetry drains it between exports. */
  readonly outbox: CollapseOutbox;
  /** Recently ended span ids (insertion order, capped): a late child's run closes promptly. */
  private readonly recentEnds: RecentEnds;
  /** The clock (Bun.nanoseconds() unless a test drives its own). */
  private readonly now: () => number;

  constructor(
    private readonly options: ResolvedCollapse,
    private readonly next: (span: SpanData) => void,
    timing: Partial<CollapseTiming> & { now?: () => number } = {},
    /** How many spans the next processor can take now (its queue headroom). */
    room: () => number = () => Infinity,
  ) {
    const { now = () => Bun.nanoseconds(), ...rest } = timing;

    this.now = now;
    this.timing = { ...COLLAPSE_TIMING, ...COLLAPSE_LIMITS, ...rest };
    this.outbox = new CollapseOutbox(next, room, this.timing.maxOutbox);
    this.recentEnds = new RecentEnds(this.timing.maxRecentEnds, ms(this.timing.idleMs));
    this.releaseTracking = trackPropagation(this.timing.graceMs);
  }

  onEnd(span: Span): void {
    if (this.closed) return this.next(span);

    const now = this.now();

    if (this.runs.has(span.spanId)) this.parentEnded(span.spanId, now);

    // Every end is remembered for a while: a run opened under this span later (children it
    // didn't await, after its own runs closed) still knows the parent ended.
    this.recentEnds.note(span.spanId, now);

    if (!this.hold(span, now)) this.next(span);
  }

  /** Whether the span joined its run as a fold candidate (and so goes no further now). */
  private hold(span: Span, now: number): boolean {
    const parentId = span.parentSpanId;

    if (parentId === undefined || span.parentRemote) return false;

    const key = collapseKey(span, this.options);

    // No key attribute: only the name would match, too loose to call the spans the same.
    if (key === undefined) return false;

    let group = this.runs.get(parentId);
    let run = group?.get(key);
    const keep = keepsWhole(span);

    // Kept whole, it opens no run (it could never fold); it counts in one already open.
    if (keep && !run) return false;

    if (!run) {
      if (this.tracked >= this.timing.maxRuns) {
        this.runsFull++;

        return false;
      }

      run = newRun();

      if (!group) {
        this.runs.set(parentId, (group = new Map()));
        // The parent may have ended already (children it didn't await): close after the hold.
        const endedAt = this.recentEnds.get(parentId);

        if (endedAt !== undefined) this.ended.set(parentId, endedAt);
      }

      group.set(key, run);
      this.tracked++;
      this.arm();
    }

    run.lastSeen = now;

    // Kept whole (never foldable, or among the first `keep`): counted at once.
    if (keep || run.kept < this.options.keep) {
      if (!keep) run.kept++;

      count(run, span);

      return false;
    }

    // A held candidate is counted in the run when it settles (folded or released).
    const entry = { span, at: now, run };

    run.firstHeld ||= now;
    run.pending.push(entry);
    this.held.add(entry);
    // Held, it can still be linked to or propagated by id: such a reference flags it.
    trackLive(span.context);

    // Memory stays bounded: past a cap the oldest (of the run, or of all) settles now.
    if (run.pending.length > this.timing.maxPendingPerRun) this.cut(run.pending[0]!);
    else if (this.held.size > this.timing.maxPending) this.cut(this.held.values().next().value!);

    return true;
  }

  /**
   * The parent of open runs ended: those with nothing held or folded close now (they kept
   * spans only); the rest close after the hold. A late child reopens through recentEnds.
   */
  private parentEnded(parentId: string, now: number): void {
    const group = this.runs.get(parentId)!;

    for (const [key, run] of group)
      if (run.pending.length === 0 && !run.sample) {
        group.delete(key);
        this.tracked--;
      }

    if (group.size === 0) this.runs.delete(parentId);
    else this.ended.set(parentId, now);
  }

  /** Settles a held candidate before its grace is out (a cap was reached); counted. */
  private cut(entry: HeldEntry): void {
    const pending = entry.run.pending;

    pending.splice(pending.indexOf(entry), 1);
    this.graceCut++;
    this.settleOne(entry);
  }

  /** One candidate leaves the hold: on whole when it got a child, else folded. */
  private settleOne(entry: HeldEntry): void {
    const { run, span } = entry;

    this.held.delete(entry);
    untrackLive(span.context);
    count(run, span);

    if (isReferenced(span.context)) return this.outbox.send(span);

    foldInto(run, span);
    // A summary's age counts from its first folded span (one sent by maxFolded starts anew).
    run.firstHeld ||= entry.at;
    this.collapsed++;

    if (run.folded >= this.timing.maxFolded) this.emit(run);
  }

  /** Folds the candidates held past the grace (all with `force`); those that got a child go on. */
  private settle(run: CollapseRun, force: boolean, now: number): void {
    const cut = force ? Infinity : now - ms(this.timing.graceMs);
    let i = 0;

    while (i < run.pending.length && run.pending[i]!.at <= cut) i++;

    // Taken off first: an emit() in settleOne() then sees only what is still held.
    for (const entry of run.pending.splice(0, i)) this.settleOne(entry);
  }

  /** Sends what the run has folded: one summary, or the span itself when it folded one. */
  private emit(run: CollapseRun): void {
    const sample = run.sample;

    if (sample && run.folded === 1) {
      // No summary sent: the run's counts go on into the next one.
      this.collapsed--;
      this.outbox.send(sample);
      resetFold(run);
    } else if (sample) {
      this.outbox.send(summarySpan(run, sample, this.options));
      resetRun(run);
    }

    run.firstHeld = run.pending[0]?.at ?? 0;
  }

  /** Settles, summarises and closes runs by their own age and state. */
  private sweep(mode: 'timer' | 'flush' | 'close' = 'timer'): void {
    const now = this.now();
    const grace = ms(this.timing.graceMs);
    const force = mode !== 'timer';

    for (const [parentId, group] of this.runs) {
      const endedAt = this.ended.get(parentId);
      // A flush closes the runs of ended parents only: the others keep their kept count.
      const closing =
        mode === 'close' || (endedAt !== undefined && (force || now - endedAt >= grace));

      for (const [key, run] of group) {
        this.settle(run, force, now);
        const idle = now - run.lastSeen >= ms(this.timing.idleMs);

        if (run.pending.length === 0 && (closing || idle)) {
          this.emit(run);
          group.delete(key);
          this.tracked--;
        } else if (force || (run.firstHeld && now - run.firstHeld >= ms(this.timing.maxAgeMs)))
          this.emit(run);
      }

      if (group.size === 0) {
        this.runs.delete(parentId);
        this.ended.delete(parentId);
      }
    }
  }

  /** The sweep, every `graceMs` while runs are open; unref'd, it never keeps the process alive. */
  private arm(): void {
    if (this.timer !== undefined) return;

    // Detached: the timer would otherwise keep the context of the span that armed it, and
    // summaries would be sent under a request that ended long ago.
    runDetached(() => {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.outbox.drain();
        this.sweep();

        if (this.tracked > 0 || this.outbox.waiting > 0) this.arm();
      }, this.timing.graceMs);
      this.timer.unref?.();
    });
  }

  /**
   * Folds what is held and sends what each run has folded now. Runs stay open (and keep their
   * kept count) unless their parent ended.
   */
  flush(): void {
    this.stopTimer();
    this.sweep('flush');

    if (this.tracked > 0) this.arm();
  }

  /**
   * Sends everything held and every summary, then passes spans straight through: those ending
   * while the processor after it flushes are exported whole, never held past its close. Settles
   * before releasing tracking: the last stage's release clears the by-id references.
   */
  shutdown(): void {
    this.closed = true;
    this.stopTimer();
    this.sweep('close');
    this.releaseTracking();
  }

  private stopTimer(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

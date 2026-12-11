import { ChildWorkflowFailedError, restoreError, WorkflowIdConflictError } from '../errors';
import type {
  ChildWorkflowHandle,
  ChildWorkflowOptions,
  WorkflowRef,
} from '../interfaces/workflow-context.interface';
import { checkId } from '../utils/identifiers';
import { hashText, serializeError, toJson } from '../utils/json';
import { isFinal, MAX_ID_LENGTH, MAX_STEP_NAME_LENGTH } from '../workflows.constants';
import type { WorkflowStatus } from '../workflows.types';
import { HALT, type ExecutionState } from './execution-state';
import { buildInstance } from './instance-builder';

/** A child's handle: its id, and a durable wait for its result. */
function handleOf<O>(s: ExecutionState, id: string): ChildWorkflowHandle<O> {
  return { kind: 'child', id, result: () => childResultOp<O>(s, id) };
}

/**
 * The implicit id of a child: `<parent id>:<workflow>:<hash of its input>`, with `#2`, `#3`...
 * when the same workflow is started again with the same input. It depends on what is started,
 * not on the order starts happen in, so concurrent branches get the same ids on every replay
 * (two starts with identical input are interchangeable). Over 191 characters it is hashed.
 */
function implicitId(s: ExecutionState, name: string, inputJson: string | null): string {
  const base = `${s.id}:${name}:${hashText(inputJson)}`;
  const n = s.childOccurrence(base);
  const id = n === 1 ? base : `${base}#${n}`;

  if (id.length <= MAX_ID_LENGTH) return id;

  return `child:${new Bun.CryptoHasher('sha256').update(id).digest('hex')}`;
}

/** `ctx.startChild()`: create the child once (its id is deterministic) and journal it. */
export function startChildOp<O>(
  s: ExecutionState,
  workflow: WorkflowRef,
  input: unknown,
  options: ChildWorkflowOptions = {},
): Promise<ChildWorkflowHandle<O>> {
  s.guard('startChild');
  const { name } = s.host.registry.resolve(workflow, options.version);
  const json = toJson(input, `child workflow "${name}" input`);
  const id =
    options.id === undefined ? implicitId(s, name, json) : checkId(options.id, 'child workflow id');
  // Built now, in run(): a bad option (priority, id, timeout, key) throws here.
  const row = buildInstance(
    s.host.registry,
    workflow,
    input,
    {
      id,
      parentId: s.id,
      parentClose: options.parentClose,
      priority: options.priority ?? s.record.priority,
      timeout: options.timeout,
      version: options.version,
      concurrencyKey: options.concurrencyKey,
      rateLimitKey: options.rateLimitKey,
    },
    s.now(),
  );
  const slot = s.claim('child', id);

  if (!slot) return s.halt();

  const { seq, entry } = slot;

  if (entry?.state === 'done') return Promise.resolve(handleOf<O>(s, id));

  if (entry?.state === 'failed')
    return Promise.reject(
      entry.error ? restoreError(entry.error) : new WorkflowIdConflictError(id),
    );

  if (s.mode === 'unwind') return s.halt();

  return s.track<ChildWorkflowHandle<O>>(async () => {
    try {
      await s.host.createChild(row);
    } catch (error) {
      if (!(error instanceof WorkflowIdConflictError)) throw error;

      const e = await s.persist([
        s.entry(seq, 'child', id, 'failed', { error: serializeError(error) }),
      ]);

      return e === HALT ? HALT : { error };
    }

    const e = await s.persist([s.entry(seq, 'child', id, 'done', { result: { id } })]);

    if (e === HALT) return HALT;

    s.host.notify();

    return { value: handleOf<O>(s, id) };
  });
}

/** `handle.result()`: the child's output once it ends (journaled), or its failure. */
export function childResultOp<O>(s: ExecutionState, id: string): Promise<O> {
  s.guard('result');
  checkId(id, 'child id', MAX_STEP_NAME_LENGTH);
  const slot = s.claim('child-result', id, false); // asked again, it answers the same

  if (!slot) return s.halt();

  const { seq, entry } = slot;

  if (entry?.state === 'done') return Promise.resolve(entry.result as O);

  if (entry?.state === 'failed')
    return Promise.reject(resultFailure(id, entry.result, entry.error));

  if (s.mode === 'unwind') return s.halt();

  return s.track<O>(async () => {
    const child = await s.host.store.getInstance(id);

    if (child && !isFinal(child.status)) {
      s.suspendUntil(undefined);

      return HALT;
    }

    const status: WorkflowStatus = child?.status ?? 'cancelled';
    const stored = await s.persist([
      child?.status === 'completed'
        ? s.entry(seq, 'child-result', id, 'done', { result: child.output })
        : s.entry(seq, 'child-result', id, 'failed', { result: { status }, error: child?.error }),
    ]);

    if (stored === HALT) return HALT;

    const e = stored[0]!;

    return e.state === 'done'
      ? { value: e.result as O }
      : { error: resultFailure(id, e.result, e.error) };
  });
}

function resultFailure(
  id: string,
  result: unknown,
  error: ReturnType<typeof serializeError> | undefined,
) {
  const status = (result as { status?: WorkflowStatus } | undefined)?.status ?? 'failed';

  return new ChildWorkflowFailedError(id, status, error);
}

/**
 * `ctx.commit()`: journal the point. Compensations of steps that finished before it (by journal
 * time; at the same time, those registered before it) are dropped, so a step a concurrent
 * branch finishes after the commit is still undone.
 */
export function commitOp(s: ExecutionState, name: string): Promise<void> {
  s.guard('commit');
  checkId(name, 'ctx.commit() name', MAX_STEP_NAME_LENGTH);
  const slot = s.claim('commit', name);

  if (!slot) return s.halt();

  const { seq, entry } = slot;

  if (entry?.state === 'done') {
    markCommit(s, entry.finishedAt ?? entry.startedAt);

    return Promise.resolve();
  }

  if (s.mode === 'unwind') return s.halt();

  return s.track(async () => {
    const e = await s.persist([s.entry(seq, 'commit', name, 'done')]);

    if (e === HALT) return HALT;

    markCommit(s, e[0]!.finishedAt ?? e[0]!.startedAt);

    return { value: undefined };
  });
}

function markCommit(s: ExecutionState, at: number): void {
  if (s.commit === undefined || at >= s.commit.at) s.commit = { at, index: s.compensations.length };
}

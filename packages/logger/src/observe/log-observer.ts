import {
  type CallEnd,
  type CallObserver,
  type CallOp,
  epochMs,
  type ObservedCall,
} from '@bunavel/core/internal';
import type { ResolvedRequestId } from '../interfaces/resolved-logger-options.interface';
import type { AccessLog } from './access-log';

/**
 * The calls the logger watches: every one but database queries and Redis commands, which get
 * no request id of their own, no access line and send no headers. A Record, so a new kind of
 * call has to be listed here.
 */
const WATCHED: Record<CallOp, boolean> = {
  http: true,
  rpc: true,
  event: true,
  job: true,
  schedule: true,
  command: true,
  query: true,
  'cqrs.event': true,
  graphql: true,
  fetch: true,
  span: true,
  db: false,
  redis: false,
};

const LOGGED_OPS: ReadonlySet<CallOp> = new Set(
  (Object.keys(WATCHED) as CallOp[]).filter((op) => WATCHED[op]),
);

/**
 * The logger's part in every observed call: a request id for requests, messages and jobs
 * (a valid incoming one, the parent call's, or a new one), echoed on HTTP responses and
 * sent on outgoing calls; and the access log line when the call ends.
 */
export class LogObserver implements CallObserver {
  readonly ops = LOGGED_OPS;

  constructor(
    private readonly requestId: ResolvedRequestId | undefined,
    private readonly access: AccessLog,
  ) {}

  start(call: ObservedCall): void {
    const rid = this.requestId;

    if (!rid || call.kind === 'client' || call.kind === 'producer') return;

    const entry = call.kind === 'server' || call.kind === 'consumer';

    if (!entry && call.parent !== undefined) return;

    let id: string | undefined;

    if (entry && (rid.trustIncoming ?? call.op !== 'http')) {
      const incoming = call.carrier?.get(rid.header);

      if (incoming && rid.validate(incoming)) id = incoming;
    }

    call.requestId = id ?? call.requestId ?? rid.generate(epochMs(call.startNs));

    if (rid.echo && call.op === 'http')
      (call.responseHeaders ??= []).push([rid.header, call.requestId]);
  }

  end(call: ObservedCall, result: CallEnd): void {
    this.access.end(call, result);
  }

  inject(call: ObservedCall, set: (key: string, value: string) => void): void {
    if (this.requestId && call.requestId !== undefined) set(this.requestId.header, call.requestId);
  }
}

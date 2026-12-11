import type { InngestTestEngine } from '@inngest/test';
import { unwrap } from './failed-step';
import type { InngestStepCall } from './interfaces/inngest-step-call.interface';

/** Step state is keyed by the SHA-1 of the step id (the SDK's `hashId`): key it by id. */
export function stateById(
  state: InngestTestEngine.MockState,
  calls: InngestStepCall[],
): InngestTestEngine.MockState {
  const byHash = new Map<string, string>();

  for (const { id } of calls) byHash.set(new Bun.CryptoHasher('sha1').update(id).digest('hex'), id);

  const out: InngestTestEngine.MockState = {};

  for (const [hash, promise] of Object.entries(state)) {
    const id = byHash.get(hash) ?? hash;

    out[id] = promise.then((v) => unwrap(id, v));
    out[id].catch(() => {}); // only rejects for whoever awaits it
  }

  return out;
}

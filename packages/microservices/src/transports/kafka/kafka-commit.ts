import type { Delivery } from './kafka-partitions';

/** ms between asks to flush a commit that hasn't settled. */
const COMMIT_NUDGE_INTERVAL = 500;

/**
 * Commits a record's offset through its stream. Settles once it is committed, has failed
 * (`warn` is called), or no longer should be (`live()` false: the partition was lost or the
 * server is closing, so the record is left uncommitted and delivered again).
 *
 * platformatic queues a commit made while the consumer rejoins its group and flushes it on the
 * next commit: with nothing else committing, it would wait forever. So it's asked again.
 */
export function commitRecord(
  delivery: Delivery,
  live: () => boolean,
  warn: (message: string) => void,
): Promise<void> {
  const { message } = delivery;
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearInterval(nudge);
      resolve();
    };
    const attempt = () => {
      if (settled) return;
      if (!delivery.owned() || !live()) return finish();
      Promise.resolve()
        .then(() => message.commit())
        .then(finish, (error: unknown) => {
          if (settled) return;
          warn(
            `KAFKA: could not commit offset ${message.offset} of ${message.topic}[${message.partition}]: ${(error as Error)?.message ?? error}`,
          );
          finish();
        });
    };
    const nudge = setInterval(attempt, COMMIT_NUDGE_INTERVAL);
    attempt();
  });
}

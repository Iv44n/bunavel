/** The oldest Bun bunavel runs on (`engines.bun`). */
export const MIN_BUN = '1.5.0';

/**
 * Throws when this Bun is older than bunavel needs: it relies on Bun 1.5's behaviour (Redis
 * subscriptions restored after a reconnect, Bun.serve's file and route answers), which an older
 * Bun gets subtly wrong instead of failing.
 */
export function requireBun(version: string = Bun.version): void {
  if (Bun.semver.order(version, MIN_BUN) < 0)
    throw new Error(
      `bunavel needs Bun ${MIN_BUN} or later, and this is Bun ${version}. Upgrade with \`bun upgrade\`.`,
    );
}

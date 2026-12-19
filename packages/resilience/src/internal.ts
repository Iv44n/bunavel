/**
 * @internal Building blocks for first-party bunavel packages (`@bunavel/http-client`). Not
 * covered by semver; apps should import from '@bunavel/resilience'.
 */
export { resolveRetry } from './utils/resolve-retry';
export { sleep } from './utils/sleep';
export { toTimerMs } from './utils/to-timer-ms';

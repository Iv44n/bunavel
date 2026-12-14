import { SetMetadata } from 'bunavel';

export const COUNT_BY_IP = Symbol('count-by-ip');

/**
 * Counts a route's requests by client IP even when an issued API key is sent, so a key doesn't
 * buy more attempts (password guesses on a login route, for example).
 */
export const CountByIp = () => SetMetadata(COUNT_BY_IP, true);

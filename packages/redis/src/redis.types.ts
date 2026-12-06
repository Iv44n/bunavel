/** Called for every message on a subscribed channel. A returned promise is awaited for errors only. */
export type RedisMessageHandler = (message: string, channel: string) => unknown;
export type RedisJsonHandler<T> = (value: T, channel: string) => unknown;
/** Removes the handler; unsubscribes the channel on Redis when it was the last one. Idempotent. */
export type RedisUnsubscribe = () => Promise<void>;

export type Listener = (message: string, channel: string) => void;

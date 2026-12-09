/**
 * Carries room and namespace broadcasts between app instances, so `WsServer.to(room).emit()`,
 * `client.broadcast()` and namespace emits reach clients connected to other instances.
 * `@bunavel/redis` provides `RedisWsAdapter`; set one with `app.useWebSocketAdapter()`.
 *
 * Messages are Bun pub/sub topics and the frames published on them. An adapter must not hand
 * an instance its own messages back (they were already published locally).
 */
export interface WsAdapter {
  /**
   * Starts relaying, when the app listens: `deliver` publishes a message from another
   * instance to this instance's subscribers. listen() waits for a returned promise.
   */
  open(deliver: (topic: string, payload: string, compress: boolean) => void): void | Promise<void>;
  /** Sends a message this instance published locally to the other instances. */
  publish(topic: string, payload: string, compress: boolean): void;
  /** Stops relaying, when the app closes. */
  close(): void | Promise<void>;
}

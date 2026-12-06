export interface OnRedisMessageOptions {
  /** Named connection (`RedisModule.forRoot({ name })`). Default: the default connection. */
  connection?: string;
  /** Parse each message as JSON before calling the method. */
  json?: boolean;
}

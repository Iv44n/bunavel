/** The Redis transport's context: the channel a message came on. */
export class RedisContext {
  constructor(private readonly channel: string) {}

  getChannel(): string {
    return this.channel;
  }

  getPattern(): string {
    return this.channel;
  }
}

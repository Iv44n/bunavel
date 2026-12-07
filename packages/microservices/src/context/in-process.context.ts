/** The in-process transport's context: the bus a message came over. */
export class InProcessContext {
  constructor(
    private readonly bus: string,
    private readonly pattern: string,
  ) {}

  /** The bus name the server listens on (`options.name`, default `'default'`). */
  getBus(): string {
    return this.bus;
  }

  getPattern(): string {
    return this.pattern;
  }
}

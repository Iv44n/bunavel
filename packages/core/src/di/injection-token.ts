/** A typed token for non-class providers: `new InjectionToken<Config>('Config')`. */
export class InjectionToken<T> {
  declare readonly __type?: T;
  constructor(readonly description: string) {}
  toString(): string {
    return `InjectionToken(${this.description})`;
  }
}

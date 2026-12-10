// A global module the app imports at boot: lazily loaded modules inject it without importing it.
import { Module } from 'bunavel';

export class SharedClock {
  static built = 0;
  constructor() {
    SharedClock.built++;
  }
  now(): number {
    return 42;
  }
}

@Module({ providers: [SharedClock], exports: [SharedClock], global: true })
export class SharedModule {}

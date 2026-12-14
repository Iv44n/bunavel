import { Injectable, type OnApplicationShutdown, type OnModuleInit } from 'bunavel';
import { hotState } from '../common/hot-state';

/** The timer is kept in hot state, so the instance of the next reload can stop this one's. */
const tickerState = () =>
  hotState('ticker', () => ({
    handle: undefined as ReturnType<typeof setInterval> | undefined,
    ticks: 0,
  }));

/**
 * Background work under `--hot`: the previous app is never closed on a reload, so its
 * onApplicationShutdown doesn't run and its interval would keep firing next to the new one.
 */
@Injectable()
export class TickerService implements OnModuleInit, OnApplicationShutdown {
  private readonly timer = tickerState();

  get ticks(): number {
    return this.timer.ticks;
  }

  onModuleInit() {
    clearInterval(this.timer.handle); // the previous reload's interval, if any
    this.timer.handle = setInterval(() => this.timer.ticks++, 1000);
    this.timer.handle.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer.handle);
    this.timer.handle = undefined;
  }
}

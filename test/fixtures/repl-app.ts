// The app test/repl*.test.ts drive: a service with sync and async methods, a request-scoped
// provider, a second module and a shutdown hook that prints, so a test sees it ran.
import { Injectable, InjectionToken, Module, Scope, inject } from 'bunavel';

export const GREETING = new InjectionToken<string>('GREETING');

@Injectable()
export class UsersService {
  private readonly greeting = inject(GREETING);

  hello(name: string) {
    return `${this.greeting}, ${name}`;
  }

  async findAll() {
    await Bun.sleep(5);

    return [{ id: 1, name: 'Ada' }];
  }
}

@Injectable({ scope: Scope.REQUEST })
export class RequestCounter {
  count = 0;

  bump() {
    return ++this.count;
  }
}

@Module({
  providers: [UsersService, { provide: GREETING, useValue: 'Hello' }],
  exports: [UsersService],
})
export class UsersModule {}

@Injectable()
export class ShutdownProbe {
  onApplicationShutdown(signal?: string) {
    console.log(`onApplicationShutdown ran (${signal ?? 'close'})`);
  }
}

@Module({ imports: [UsersModule], providers: [RequestCounter, ShutdownProbe] })
export class AppModule {}

// What every command of the sample app needs: a little config and a greeter.
import { Module } from 'bunavel';

export class Greeter {
  greet(name: string): string {
    return `hello ${name}`;
  }
}

@Module({ providers: [Greeter], exports: [Greeter], global: true })
export class CoreModule {}

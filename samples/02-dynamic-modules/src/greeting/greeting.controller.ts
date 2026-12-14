import { Controller, Get, NotFoundException, inject, type Ctx } from 'bunavel';
import { ConfigService } from '../config/config.service';

@Controller()
export class GreetingController {
  // ConfigModule is global, so GreetingModule sees ConfigService without importing it.
  private readonly config = inject(ConfigService);

  @Get('/')
  hello() {
    return {
      environment: this.config.environment,
      message: `${this.config.getOrThrow('greeting')}, ${this.config.getOrThrow('audience')}!`,
    };
  }

  @Get('/config/:key')
  value(ctx: Ctx<'/config/:key'>) {
    const value = this.config.get(ctx.params.key);

    if (value === undefined) throw new NotFoundException(`No config key "${ctx.params.key}"`);

    return { [ctx.params.key]: value };
  }
}

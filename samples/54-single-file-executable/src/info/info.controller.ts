import { Controller, Get } from 'bunavel';

/** Tells you how the app is running: from sources, or as a compiled executable. */
@Controller('/info')
export class InfoController {
  @Get('/')
  info() {
    return {
      app: 'quotes',
      standalone: Bun.isStandaloneExecutable,
      bun: Bun.version,
    };
  }
}

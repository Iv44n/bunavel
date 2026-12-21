import { Controller, Get } from 'bunavel';

/** A default export: the map imports it as `import type DefaultExportController from`. */
@Controller('defaults')
export default class DefaultExportController {
  @Get('/')
  get() {
    return { default: true };
  }
}

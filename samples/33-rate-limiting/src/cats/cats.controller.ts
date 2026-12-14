import { Controller, Get } from 'bunavel';

/** The module's limits as configured: 3 a second and 20 a minute per client. */
@Controller('/cats')
export class CatsController {
  @Get('/')
  findAll() {
    return [{ id: 1, name: 'Tom' }];
  }
}

import { Controller, Get } from 'bunavel';

@Controller('api')
export class ApiController {
  // The page's script fetches this; routes take precedence over files.
  @Get('/time')
  time() {
    return { now: new Date().toISOString() };
  }
}

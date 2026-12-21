// `bunavel routes src/versioned.module.ts`: versioning is turned on in main.ts, not here, so the
// command points at writeRouteTypes() (test/client-routes.test.ts).
import { Controller, Get, Module, Version } from 'bunavel';

@Controller('versioned')
class VersionedController {
  @Version('1')
  @Get('/')
  get() {
    return 1;
  }
}

@Module({ controllers: [VersionedController] })
export class VersionedModule {}

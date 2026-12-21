// The app test/client.test.ts calls and `bunavel routes` (test/client-routes.test.ts) maps.
import { Module } from 'bunavel';
import { UsersController as AdminUsersController } from './admin/users.controller';
import DefaultExportController from './default-export.controller';
import { MiscController } from './misc.controller';
import { UsersController } from './users/users.controller';

@Module({
  controllers: [UsersController, AdminUsersController, MiscController, DefaultExportController],
})
export class AppModule {}

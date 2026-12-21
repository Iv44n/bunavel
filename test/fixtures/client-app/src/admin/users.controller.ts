import { Controller, Get } from 'bunavel';

/** Same class name as users/users.controller.ts: the map imports it under another name. */
@Controller('admin/users')
export class UsersController {
  @Get('/')
  list() {
    return [{ id: 1, admin: true }];
  }
}

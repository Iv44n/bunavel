// Written by `bunavel routes`: the typed client map (bunavel/client). Do not edit.
import type { Route } from 'bunavel/client';
import type DefaultExportController from './default-export.controller';
import type { MiscController } from './misc.controller';
import type { UsersController as UsersController2 } from './admin/users.controller';
import type { UsersController } from './users/users.controller';

export type ApiRoutes = {
  'DELETE /users/:id': Route<UsersController, 'remove'>;
  'GET /admin/users': Route<UsersController2, 'list'>;
  'GET /defaults': Route<DefaultExportController, 'get'>;
  'GET /misc/echo/:word': Route<MiscController, 'echo'>;
  'GET /misc/empty': Route<MiscController, 'empty'>;
  'GET /misc/files/*path': Route<MiscController, 'file'>;
  'GET /misc/health': Route<MiscController, 'health'>;
  'GET /misc/hidden': Route<MiscController, 'hidden'>;
  'GET /misc/item/:id': Route<MiscController, 'item'>;
  'GET /misc/maybe/:on': Route<MiscController, 'maybe'>;
  'GET /misc/public': Route<MiscController, 'public'>;
  'GET /misc/range/:from-:to': Route<MiscController, 'range'>;
  'GET /misc/raw': Route<MiscController, 'raw'>;
  'GET /misc/tenant': Route<MiscController, 'tenant'>;
  'GET /users': Route<UsersController, 'list'>;
  'GET /users/:id': Route<UsersController, 'findOne'>;
  'PATCH /users/:id': Route<UsersController, 'rename'>;
  'POST /misc/avatar': Route<MiscController, 'avatar', true>;
  'POST /misc/text': Route<MiscController, 'text'>;
  'POST /users': Route<UsersController, 'create'>;
};

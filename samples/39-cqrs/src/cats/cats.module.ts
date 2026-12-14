import { Module } from 'bunavel';
import { CatsController } from './cats.controller';
import { CatsRepository } from './cats.repository';
import { AdoptCatHandler } from './commands/adopt-cat.handler';
import { CreateCatHandler } from './commands/create-cat.handler';
import { RenameCatHandler } from './commands/rename-cat.handler';
import { CatHistoryHandler } from './events/cat-history.handler';
import { GetCatHistoryHandler } from './queries/get-cat-history.handler';
import { GetCatHandler } from './queries/get-cat.handler';
import { ListCatsHandler } from './queries/list-cats.handler';

// Handlers are ordinary providers: listing them is what registers them with the buses.
@Module({
  controllers: [CatsController],
  providers: [
    CatsRepository,
    CreateCatHandler,
    AdoptCatHandler,
    RenameCatHandler,
    GetCatHandler,
    ListCatsHandler,
    GetCatHistoryHandler,
    CatHistoryHandler,
  ],
})
export class CatsModule {}

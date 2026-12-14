import { Injectable, type OnApplicationBootstrap } from 'bunavel';
import { injectClient } from 'bunavel/microservices';
import { CatsPatterns } from '../cats/cats.patterns';
import type { AdoptCatDto } from '../cats/dto/adopt-cat.dto';
import type { CreateCatDto } from '../cats/dto/create-cat.dto';
import type { Cat } from '../cats/interfaces/cat.interface';
import { CATS_SERVICE } from './shelter.constants';

/**
 * Talks to the cats service. `send()` returns a cold `ReplyStream`: nothing goes out until it is
 * awaited, so each method awaits it and returns a plain Promise. `emit()` fires an event.
 */
@Injectable()
export class ShelterService implements OnApplicationBootstrap {
  private readonly cats = injectClient(CATS_SERVICE);

  /**
   * Connect at boot: the client joins its consumer group and subscribes to the reply topics
   * now, instead of on the first request.
   */
  async onApplicationBootstrap() {
    await this.cats.connect();
  }

  async create(input: CreateCatDto): Promise<Cat> {
    return await this.cats.send<Cat>(CatsPatterns.create, input);
  }

  async findAll(): Promise<Cat[]> {
    return await this.cats.send<Cat[]>(CatsPatterns.list, null);
  }

  async findOne(id: number): Promise<Cat> {
    return await this.cats.send<Cat>(CatsPatterns.find, id);
  }

  /** Resolves once the event is on its way; the service records the adoption on its own time. */
  async adopt(event: AdoptCatDto): Promise<void> {
    await this.cats.emit(CatsPatterns.adopted, event);
  }
}

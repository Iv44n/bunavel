import { Injectable } from 'bunavel';
import { RmqRecordBuilder, injectClient, type Pattern } from 'bunavel/microservices';
import { CatsPatterns } from '../cats/cats.patterns';
import type { AdoptCatDto } from '../cats/dto/adopt-cat.dto';
import type { CreateCatDto } from '../cats/dto/create-cat.dto';
import type { Cat } from '../cats/interfaces/cat.interface';
import { REQUEST_TIMEOUT } from '../config/cats-transport';
import { CATS_SERVICE } from './shelter.constants';

/**
 * Talks to the cats service. `send()` returns a cold `ReplyStream`: nothing goes out until it is
 * awaited, so each method awaits it and returns a plain Promise. `emit()` fires an event.
 *
 * Requests carry an AMQP `expiration` equal to the client's timeout: one nobody took in time
 * leaves the queue when the caller gives up, instead of running later for no one. Events don't
 * expire: they wait in the queue until the service is back.
 */
@Injectable()
export class ShelterService {
  private readonly cats = injectClient(CATS_SERVICE);

  create(input: CreateCatDto): Promise<Cat> {
    return this.request<Cat>(CatsPatterns.create, input);
  }

  findAll(): Promise<Cat[]> {
    return this.request<Cat[]>(CatsPatterns.list, null);
  }

  findOne(id: number): Promise<Cat> {
    return this.request<Cat>(CatsPatterns.find, id);
  }

  /** Resolves once the event is on its way; the service records the adoption on its own time. */
  async adopt(event: AdoptCatDto): Promise<void> {
    await this.cats.emit(CatsPatterns.adopted, event);
  }

  private async request<T>(pattern: Pattern, data: unknown): Promise<T> {
    const record = new RmqRecordBuilder(data)
      .setOptions({ expiration: String(REQUEST_TIMEOUT) })
      .build();

    return await this.cats.send<T>(pattern, record);
  }
}

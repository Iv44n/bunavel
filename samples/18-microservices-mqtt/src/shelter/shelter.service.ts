import { Injectable } from 'bunavel';
import { MqttRecordBuilder, injectClient } from 'bunavel/microservices';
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
export class ShelterService {
  private readonly cats = injectClient(CATS_SERVICE);

  async create(input: CreateCatDto): Promise<Cat> {
    return await this.cats.send<Cat>(CatsPatterns.create, input);
  }

  async findAll(): Promise<Cat[]> {
    return await this.cats.send<Cat[]>(CatsPatterns.list, null);
  }

  async findOne(id: number): Promise<Cat> {
    return await this.cats.send<Cat>(CatsPatterns.find, id);
  }

  /**
   * Published with QoS 1, so `emit()` resolves once the broker acknowledged the event. The
   * service records the adoption on its own time.
   */
  async adopt(event: AdoptCatDto): Promise<void> {
    await this.cats.emit(CatsPatterns.adopted, new MqttRecordBuilder(event).setQoS(1).build());
  }
}

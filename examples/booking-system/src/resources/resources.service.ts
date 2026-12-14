import { Injectable, NotFoundException, UnprocessableEntityException, inject } from 'bunavel';
import { bookingRules } from '../common/booking-rules';
import { localIso } from '../common/time';
import type { CreateResource, UpdateResource } from './dto/resource.dto';
import type { Resource, Slot, SlotRow } from './interfaces/resource.interface';
import { ResourcesRepository } from './resources.repository';

@Injectable()
export class ResourcesService {
  private readonly resources = inject(ResourcesRepository);
  private readonly rules = bookingRules();

  findAll(isStaff: boolean): Promise<Resource[]> {
    return this.resources.findAll(isStaff);
  }

  async findOne(id: number, isStaff: boolean): Promise<Resource> {
    const resource = await this.resources.findOne(id);

    if (!resource || (!resource.active && !isStaff)) {
      throw new NotFoundException(`Resource ${id} not found`);
    }

    return resource;
  }

  async create(input: CreateResource): Promise<Resource> {
    await this.checkTimeZone(input.timeZone);

    return this.resources.create(input);
  }

  async update(id: number, input: UpdateResource): Promise<Resource> {
    if (input.timeZone) await this.checkTimeZone(input.timeZone);

    const current = await this.resources.findOne(id);

    if (!current) throw new NotFoundException(`Resource ${id} not found`);

    // The DTO checks the order when both times are sent; this covers one of them alone.
    if ((input.closesAt ?? current.closesAt) <= (input.opensAt ?? current.opensAt)) {
      throw new UnprocessableEntityException('closesAt must be after opensAt');
    }

    return (await this.resources.update(id, input))!;
  }

  /** The free slots of a calendar day in the resource's time zone. */
  async freeSlots(id: number, date: string) {
    const resource = await this.findOne(id, false);
    const rows = await this.resources.slots(id, date, this.rules.horizonDays);

    return {
      resourceId: id,
      date,
      timeZone: resource.timeZone,
      slots: rows.filter((r) => r.free).map((r) => toSlot(r, resource.timeZone)),
    };
  }

  private async checkTimeZone(name: string): Promise<void> {
    if (!(await this.resources.knowsTimeZone(name))) {
      throw new UnprocessableEntityException(`Unknown time zone ${name}`);
    }
  }
}

export function toSlot(row: SlotRow, timeZone: string): Slot {
  return {
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    localStartsAt: localIso(row.startsAt, timeZone),
    localEndsAt: localIso(row.endsAt, timeZone),
  };
}

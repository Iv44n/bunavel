import { Injectable, inject } from 'bunavel';
import { Sql } from 'bunavel/sql';
import type { CreateResource, UpdateResource } from './dto/resource.dto';
import type { Resource, SlotRow } from './interfaces/resource.interface';

@Injectable()
export class ResourcesRepository {
  private readonly sql = inject(Sql);

  findAll(includeInactive: boolean): Promise<Resource[]> {
    return this.sql<Resource[]>`
      ${this.select(this.sql)} where active or ${includeInactive} order by id`;
  }

  async findOne(id: number, db: Sql = this.sql): Promise<Resource | undefined> {
    const [resource] = await db<Resource[]>`${this.select(db)} where id = ${id}`;

    return resource;
  }

  /**
   * Reads a resource and locks its row until the transaction ends. Every booking of the
   * resource takes this lock first, so bookings of one resource happen one at a time.
   */
  async lock(db: Sql, id: number): Promise<Resource | undefined> {
    const [resource] = await db<Resource[]>`${this.select(db)} where id = ${id} for update`;

    return resource;
  }

  async create(input: CreateResource): Promise<Resource> {
    const [row] = await this.sql<{ id: number }[]>`
      insert into resources (name, time_zone, opens_at, closes_at, slot_minutes)
      values (${input.name}, ${input.timeZone}, ${input.opensAt}, ${input.closesAt},
              ${input.slotMinutes})
      returning id`;

    return (await this.findOne(row!.id))!;
  }

  async update(id: number, input: UpdateResource): Promise<Resource | undefined> {
    const result = await this.sql`
      update resources set
        name = coalesce(${input.name ?? null}, name),
        time_zone = coalesce(${input.timeZone ?? null}, time_zone),
        opens_at = coalesce(${input.opensAt ?? null}::time, opens_at),
        closes_at = coalesce(${input.closesAt ?? null}::time, closes_at),
        slot_minutes = coalesce(${input.slotMinutes ?? null}::int, slot_minutes),
        active = coalesce(${input.active ?? null}::boolean, active)
      where id = ${id}`;

    return result.count > 0 ? this.findOne(id) : undefined;
  }

  /** Whether Postgres, which computes the slots, knows the time zone too. */
  async knowsTimeZone(name: string): Promise<boolean> {
    const [row] = await this.sql`select 1 from pg_timezone_names where name = ${name}`;

    return row !== undefined;
  }

  /**
   * The slots of one local calendar day that haven't started yet and start within the next
   * `horizonDays`, and whether each is free.
   * `date + opens_at` is a wall-clock time; `at time zone` turns it into an instant using the
   * zone's rules for that date, so 09:00 in Berlin is 08:00Z in winter and 07:00Z in summer.
   */
  slots(id: number, date: string, horizonDays: number, db: Sql = this.sql): Promise<SlotRow[]> {
    return db<SlotRow[]>`
      select s as "startsAt", s + make_interval(mins => r.slot_minutes) as "endsAt",
             not exists (
               select 1 from bookings b
               where b.resource_id = r.id and b.status = 'confirmed'
                 and tstzrange(b.starts_at, b.ends_at, '[)')
                     && tstzrange(s, s + make_interval(mins => r.slot_minutes), '[)')
             ) as free
      from resources r,
           generate_series(
             (${date}::date + r.opens_at) at time zone r.time_zone,
             (${date}::date + r.closes_at) at time zone r.time_zone
               - make_interval(mins => r.slot_minutes),
             make_interval(mins => r.slot_minutes)
           ) s
      where r.id = ${id} and s > now() and s <= now() + make_interval(days => ${horizonDays})
      order by s`;
  }

  private select(db: Sql) {
    return db`
      select id, name, time_zone as "timeZone", to_char(opens_at, 'HH24:MI') as "opensAt",
             to_char(closes_at, 'HH24:MI') as "closesAt", slot_minutes as "slotMinutes", active
      from resources`;
  }
}

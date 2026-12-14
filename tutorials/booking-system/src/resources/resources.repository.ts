import { Injectable } from 'bunavel';
import { InjectDrizzle } from 'bunavel/drizzle';
import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../database/db';
import { resources } from '../database/schema';
import type { CreateResource, UpdateResource } from './dto/resource.dto';
import type { Resource, SlotRow } from './interfaces/resource.interface';

// `time` columns read as `HH:MM:SS`; the API shows `HH:MM`.
const columns = {
  id: resources.id,
  name: resources.name,
  timeZone: resources.timeZone,
  opensAt: sql<string>`to_char(${resources.opensAt}, 'HH24:MI')`,
  closesAt: sql<string>`to_char(${resources.closesAt}, 'HH24:MI')`,
  slotMinutes: resources.slotMinutes,
  active: resources.active,
};

@Injectable()
export class ResourcesRepository {
  @InjectDrizzle() private readonly db!: Db;

  async findAll(includeInactive: boolean): Promise<Resource[]> {
    return this.db
      .select(columns)
      .from(resources)
      .where(includeInactive ? undefined : eq(resources.active, true))
      .orderBy(asc(resources.id));
  }

  async findOne(id: number): Promise<Resource | undefined> {
    const [resource] = await this.db.select(columns).from(resources).where(eq(resources.id, id));

    return resource;
  }

  /**
   * Reads a resource and locks its row until the transaction ends. Every booking of the
   * resource takes this lock first, so bookings of one resource happen one at a time.
   */
  async lock(id: number): Promise<Resource | undefined> {
    const [resource] = await this.db
      .select(columns)
      .from(resources)
      .where(eq(resources.id, id))
      .for('update');

    return resource;
  }

  async create(input: CreateResource): Promise<Resource> {
    const [row] = await this.db.insert(resources).values(input).returning({ id: resources.id });

    return (await this.findOne(row!.id))!;
  }

  /** Changes the fields `input` holds; resolves undefined when there is no such resource. */
  async update(id: number, input: UpdateResource): Promise<Resource | undefined> {
    // Drizzle leaves out undefined fields; with none left there is nothing to set.
    if (Object.values(input).every((value) => value === undefined)) return this.findOne(id);

    const rows = await this.db
      .update(resources)
      .set(input)
      .where(eq(resources.id, id))
      .returning({ id: resources.id });

    return rows.length > 0 ? this.findOne(id) : undefined;
  }

  /** Whether Postgres, which computes the slots, knows the time zone too. */
  async knowsTimeZone(name: string): Promise<boolean> {
    const rows = await this.db.execute(sql`select 1 from pg_timezone_names where name = ${name}`);

    return rows.length > 0;
  }

  /**
   * The slots of one local calendar day that haven't started yet and start within the next
   * `horizonDays`, and whether each is free.
   * `date + opens_at` is a wall-clock time; `at time zone` turns it into an instant using the
   * zone's rules for that date, so 09:00 in Berlin is 08:00Z in winter and 07:00Z in summer.
   * Drizzle has no builder for `generate_series`, so this one is written with `sql`.
   */
  async slots(id: number, date: string, horizonDays: number): Promise<SlotRow[]> {
    const rows = await this.db.execute(sql`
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
      order by s`);

    // Raw SQL has no column types: the select above gives each row this shape.
    return rows as SlotRow[];
  }
}

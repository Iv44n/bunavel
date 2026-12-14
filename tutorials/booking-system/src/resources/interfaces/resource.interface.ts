export interface Resource {
  id: number;
  name: string;
  timeZone: string;
  /** `HH:MM`, wall-clock time in `timeZone`. */
  opensAt: string;
  closesAt: string;
  slotMinutes: number;
  active: boolean;
}

/** One slot of a day, as stored: two instants. */
export interface SlotRow {
  startsAt: Date;
  endsAt: Date;
  free: boolean;
}

/** A free slot as the API shows it: UTC instants plus the resource's local times. */
export interface Slot {
  startsAt: string;
  endsAt: string;
  localStartsAt: string;
  localEndsAt: string;
}

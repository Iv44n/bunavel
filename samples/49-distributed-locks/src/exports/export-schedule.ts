/** How often the export is scheduled, in ms; 0 schedules nothing (calls through the API still run). */
export class ExportSchedule {
  constructor(readonly everyMs: number) {}
}

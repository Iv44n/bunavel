import { Injectable } from 'bunavel';
import type { ExportRun } from './interfaces/export-run.interface';

/**
 * Where exports are written. It stands in for a table updated with
 * `... where token <= ${fencingToken}`: a write carrying a token lower than the last one
 * accepted comes from a holder whose lease expired, and is refused.
 */
@Injectable()
export class ExportLog {
  private lastToken = 0;
  private readonly runs: ExportRun[] = [];

  write(run: ExportRun): boolean {
    if (run.fencingToken < this.lastToken) return false;

    this.lastToken = run.fencingToken;
    this.runs.push(run);

    return true;
  }

  list(): ExportRun[] {
    return [...this.runs];
  }
}

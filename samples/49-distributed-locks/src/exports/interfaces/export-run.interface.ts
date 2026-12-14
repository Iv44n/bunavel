export interface ExportRun {
  instance: string;
  fencingToken: number;
  at: string;
}

/**
 * What one export call did: wrote its run, or was refused by the fenced write (a newer holder
 * wrote first). A call skipped by the locks resolves `undefined` instead.
 */
export type ExportResult =
  { status: 'written'; run: ExportRun } | { status: 'fenced-out'; fencingToken: number };

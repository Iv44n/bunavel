export interface AuditEntry {
  seq: number;
  event: string;
  catId: number | undefined;
}

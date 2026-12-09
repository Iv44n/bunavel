import type { DeliveryQuery, DeliveryRow } from '../interfaces/store.interface';

/** Deliveries matching a query (tenant, ids, endpoint, status, type, since). */
export function matches(d: DeliveryRow, q: DeliveryQuery): boolean {
  return (
    (q.tenant === undefined || d.tenant === q.tenant) &&
    (q.ids === undefined || q.ids.includes(d.id)) &&
    (q.endpointId === undefined || d.endpointId === q.endpointId) &&
    (q.status === undefined || d.status === q.status) &&
    (q.type === undefined || d.type === q.type) &&
    (q.since === undefined || d.createdAt >= q.since)
  );
}

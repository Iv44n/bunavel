export interface User {
  id: number;
  name: string;
  email: string;
  /** Whether the user gets the daily digest. */
  digest: boolean;
  /** ISO 8601, UTC. */
  createdAt: string;
}

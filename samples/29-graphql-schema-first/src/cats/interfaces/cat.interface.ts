/**
 * A cat as the service stores it. `humanAge` and `owner` aren't stored: field resolvers compute
 * them from `age` and `ownerId`.
 */
export interface Cat {
  id: string;
  name: string;
  age: number;
  nickname?: string | null;
  ownerId: string;
}

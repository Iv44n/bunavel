/** One published event about a cat, as GET /cats/:id/history shows it. */
export type HistoryEntry =
  | { type: 'CatAdopted'; catId: number; owner: string }
  | { type: 'CatRenamed'; catId: number; name: string };

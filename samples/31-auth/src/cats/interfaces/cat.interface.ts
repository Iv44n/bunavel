export interface Cat {
  id: number;
  name: string;
  /** The id of the user who added it. */
  ownerId: string;
}

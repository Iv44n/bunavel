/** A row of the notes table, as the service returns it. */
export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface NotesPage {
  items: Note[];
  total: number;
  limit: number;
  offset: number;
}

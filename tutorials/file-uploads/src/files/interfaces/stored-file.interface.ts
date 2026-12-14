/** A file as the API shows it. */
export interface StoredFile {
  id: string;
  name: string;
  type: string;
  size: number;
  createdAt: string;
}

/** A file record, with what only the server needs. */
export interface FileRecord extends StoredFile {
  ownerId: string;
  storageKey: string;
}

/** How much of their quota a user has used. */
export interface Usage {
  used: number;
  quota: number;
  remaining: number;
}

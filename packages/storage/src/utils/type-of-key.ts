/**
 * The Content-Type Bun's client sends without an explicit `type`: it comes
 * from the key's extension, not from the data (a Blob's or Response's own
 * type is ignored), and is application/octet-stream when there is none.
 */
export const typeOfKey = (key: string): string =>
  Bun.file(key.slice(key.lastIndexOf('/') + 1)).type;

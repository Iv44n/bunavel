import { typeOfKey } from './type-of-key';

/**
 * The content type a disk records for a write, as Bun's client sends it. An explicit type is
 * normalized as Bun's client does (application/json gains ;charset=utf-8). A Bun.file()
 * handle normalizes it the same way, and reads nothing (a fixed name: a long key would
 * throw); a Blob's type stays as given since Bun 1.5. An empty type is no type, as for Bun's
 * client: then it comes from the key's extension.
 */
export const contentType = (key: string, type: string | undefined): string =>
  type ? Bun.file('x', { type }).type : typeOfKey(key);

/** The S3-style ETag of a file (its MD5 in quotes), read as a stream so a large file is not held in memory. */
export async function md5File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher('md5');

  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);

  return `"${hasher.digest('hex')}"`;
}

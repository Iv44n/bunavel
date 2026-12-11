import zlib from 'node:zlib';

/** A response body decoded per its Content-Encoding, as text. */
export const decode = async (res: Response): Promise<string> => {
  const bytes = new Uint8Array(await res.arrayBuffer());

  switch (res.headers.get('content-encoding')) {
    case 'zstd':
      return new TextDecoder().decode(Bun.zstdDecompressSync(bytes));
    case 'br':
      return zlib.brotliDecompressSync(bytes).toString();
    case 'gzip':
      return new TextDecoder().decode(Bun.gunzipSync(bytes));
    case 'deflate':
      return zlib.inflateSync(bytes).toString();
    default:
      return new TextDecoder().decode(bytes);
  }
};

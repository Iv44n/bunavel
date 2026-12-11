import zlib from 'node:zlib';
import { promisify } from 'node:util';
import type {
  CompressionLevels,
  CompressionQuality,
  Encoding,
} from './interfaces/compression-options.interface';

/**
 * Levels per quality, from a 12 KB and a 128 KB JSON body on Bun 1.4.5: br 4 is a quarter of
 * br 1's size for twice the time, while br 11 takes about 300 times longer than br 4.
 */
const PRESETS: Record<CompressionQuality, Record<Encoding, number>> = {
  fast: { zstd: 3, br: 4, gzip: 4, deflate: 4 },
  balanced: { zstd: 6, br: 5, gzip: 6, deflate: 6 },
  small: { zstd: 19, br: 11, gzip: 9, deflate: 9 },
};

const RANGES: Record<Encoding, [number, number]> = {
  zstd: [1, 22],
  br: [0, 11],
  gzip: [1, 9],
  deflate: [1, 9],
};

/** The level for each encoding: a preset, or explicit levels over the `'fast'` preset. @internal */
export function levelsOf(
  quality: CompressionQuality | CompressionLevels | undefined,
  fallback: CompressionQuality,
  where: string,
): Record<Encoding, number> {
  if (quality === undefined) return PRESETS[fallback];

  if (typeof quality === 'string') {
    const preset = PRESETS[quality];

    if (!preset) throw new Error(`${where}: unknown quality '${quality}'`);

    return preset;
  }

  const out = { ...PRESETS[fallback] };

  for (const [enc, level] of Object.entries(quality) as Array<[Encoding, number]>) {
    const range = RANGES[enc];

    if (!range) throw new Error(`${where}: unknown encoding '${enc}'`);

    if (!Number.isInteger(level) || level < range[0] || level > range[1])
      throw new Error(`${where}: ${enc} level must be an integer from ${range[0]} to ${range[1]}`);

    out[enc] = level;
  }

  return out;
}

const brotliParams = (level: number, size?: number): zlib.BrotliOptions => ({
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: level,
    ...(size !== undefined && { [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size }),
  },
});

const brotliAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);
const deflateAsync = promisify(zlib.deflate);

/** Compresses a whole body on this thread. @internal */
export function compressSync(enc: Encoding, data: Uint8Array, level: number): Uint8Array {
  switch (enc) {
    case 'zstd':
      return Bun.zstdCompressSync(data as Uint8Array<ArrayBuffer>, { level });
    case 'br':
      return zlib.brotliCompressSync(data, brotliParams(level, data.byteLength));
    case 'gzip':
      return Bun.gzipSync(data as Uint8Array<ArrayBuffer>, { level: level as 1 });
    case 'deflate':
      return zlib.deflateSync(data, { level });
  }
}

/** Compresses a whole body on a worker thread (Bun's and node:zlib's async APIs). @internal */
export function compressAsync(enc: Encoding, data: Uint8Array, level: number): Promise<Uint8Array> {
  switch (enc) {
    case 'zstd':
      return Bun.zstdCompress(data as Uint8Array<ArrayBuffer>, { level });
    case 'br':
      return brotliAsync(data, brotliParams(level, data.byteLength));
    case 'gzip':
      return gzipAsync(data, { level });
    case 'deflate':
      return deflateAsync(data, { level });
  }
}

/** A streaming compressor whose flush() pushes out what it holds so far. @internal */
export type StreamCompressor = zlib.Gzip | zlib.Deflate | zlib.BrotliCompress | zlib.ZstdCompress;

/** node:zlib's streams, since CompressionStream can't flush before the end. @internal */
export function streamCompressor(enc: Encoding, level: number): StreamCompressor {
  switch (enc) {
    case 'zstd':
      return zlib.createZstdCompress({
        params: { [zlib.constants.ZSTD_c_compressionLevel]: level },
      });
    case 'br':
      return zlib.createBrotliCompress(brotliParams(level));
    case 'gzip':
      return zlib.createGzip({ level });
    case 'deflate':
      return zlib.createDeflate({ level });
  }
}

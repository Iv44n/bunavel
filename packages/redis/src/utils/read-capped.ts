/**
 * Reads a response's body whole, up to `limit` bytes. A larger body isn't buffered: the
 * result is a Response that sends the bytes read so far and then the rest of the stream.
 */
export async function readCapped(res: Response, limit: number): Promise<Uint8Array | Response> {
  if (res.body === null) return new Uint8Array(0);

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) return Buffer.concat(chunks, size);

    chunks.push(value);
    size += value.byteLength;

    if (size > limit) {
      const rest = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);

          chunks.length = 0;
        },
        async pull(controller) {
          const next = await reader.read();

          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
        cancel(reason) {
          return reader.cancel(reason);
        },
      });

      return new Response(rest, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    }
  }
}

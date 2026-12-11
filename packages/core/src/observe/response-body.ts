/**
 * @internal Where a Response's body is: in memory (a string, bytes, a Blob), a file
 * (`Bun.file()` or a slice of one), or a stream (or none). Bun exposes no property for it
 * without turning the body into a stream; its inspection names the store. Inspecting reads
 * the headers, which is enough for Bun to drop a file slice's implicit 206, so pass a clone
 * (see probeResponse()).
 */
export function bodyKind(res: Response): 'memory' | 'file' | 'other' {
  const text = Bun.inspect(res);

  if (text.includes('\n  FileRef (')) return 'file';

  return /\n {2}Blob \(/.test(text) ? 'memory' : 'other';
}

/**
 * @internal The body kind of `res`, found on a clone so `res` itself is left untouched, and
 * the clone (a copy without bytes for in-memory bodies, usable in place of `res`). For a
 * stream the clone's branch is let go at once: a client's disconnect still reaches the
 * stream's cancel() through the branch that is sent.
 */
export function probeResponse(res: Response): {
  kind: 'memory' | 'file' | 'other';
  probe: Response;
} {
  const probe = res.clone() as Response;
  const kind = bodyKind(probe);

  if (kind === 'other') void probe.body?.cancel().catch(() => {});

  return { kind, probe };
}

/**
 * @internal The response's headers where reading them changes nothing: undefined for a file
 * body, whose headers Bun must not see read (a slice's implicit 206 would become a 200).
 */
export function readableHeaders(res: Response): Headers | undefined {
  return probeResponse(res).kind === 'file' ? undefined : (res.headers as Headers);
}

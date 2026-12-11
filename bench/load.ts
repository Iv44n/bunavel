export {};
// Minimal closed-loop load generator: `conns` concurrent fetch loops for `seconds`.
// Run several of these processes in parallel so the client isn't the bottleneck.
// `{uuid}` in a header value is replaced by a new UUID on every request; `expect` is a
// comma-separated list of statuses that count as success.
const [url, method, body, conns = '64', seconds = '5', headersJson = '{}', expect = '200'] =
  process.argv.slice(2) as [string, string, string, string?, string?, string?, string?];
const template: Record<string, string> = JSON.parse(headersJson);

if (body && !Object.keys(template).some((h) => h.toLowerCase() === 'content-type'))
  template['content-type'] = 'application/json';

const dynamic = Object.values(template).some((v) => v.includes('{uuid}'));
const fixed: RequestInit = { method, headers: template, ...(body && { body }) };
const init = (): RequestInit =>
  dynamic
    ? {
        ...fixed,
        headers: Object.fromEntries(
          Object.entries(template).map(([k, v]) => [
            k,
            v.replaceAll('{uuid}', crypto.randomUUID()),
          ]),
        ),
      }
    : fixed;
const good = new Set(expect.split(',').map(Number));
const deadline = performance.now() + Number(seconds) * 1000;
const latencies: number[] = [];
let ok = 0;
let bad = 0;

async function loop() {
  while (performance.now() < deadline) {
    const t = performance.now();

    try {
      const res = await fetch(url, init());

      await res.arrayBuffer();
      latencies.push(performance.now() - t);

      if (good.has(res.status)) ok++;
      else bad++;
    } catch {
      bad++; // connection refused/reset: count it rather than crash the generator
    }
  }
}

await Promise.all(Array.from({ length: Number(conns) }, loop));
// Send a fixed-size sample of latencies to keep stdout small.
const step = Math.max(1, Math.floor(latencies.length / 5000));

console.log(
  JSON.stringify({
    ok,
    bad,
    seconds: Number(seconds),
    sample: latencies.filter((_, i) => i % step === 0),
  }),
);

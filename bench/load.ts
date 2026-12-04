export {};
// Minimal closed-loop load generator: `conns` concurrent fetch loops for `seconds`.
// Run several of these processes in parallel so the client isn't the bottleneck.
const [url, method, body, conns = '64', seconds = '5'] = process.argv.slice(2) as [string, string, string, string?, string?];
const init: RequestInit = method === 'POST'
  ? { method, body, headers: { 'content-type': 'application/json' } }
  : { method };
const deadline = performance.now() + Number(seconds) * 1000;
const latencies: number[] = [];
let ok = 0;
let bad = 0;

async function loop() {
  while (performance.now() < deadline) {
    const t = performance.now();
    const res = await fetch(url, init);
    await res.arrayBuffer();
    latencies.push(performance.now() - t);
    if (res.status < 400) ok++;
    else bad++;
  }
}
await Promise.all(Array.from({ length: Number(conns) }, loop));
// Send a fixed-size sample of latencies to keep stdout small.
const step = Math.max(1, Math.floor(latencies.length / 5000));
console.log(JSON.stringify({ ok, bad, seconds: Number(seconds), sample: latencies.filter((_, i) => i % step === 0) }));

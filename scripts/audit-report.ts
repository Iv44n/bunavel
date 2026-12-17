// Report-only dependency audit for CI (.github/workflows/audit.yml):
//   bun scripts/audit-report.ts . docs
// Audits each directory's bun.lock and writes the high and critical advisories to the job summary.
// It always exits 0: a finding or an audit that couldn't run becomes a warning, not a failure.
import { appendFile } from 'node:fs/promises';

type Advisory = { title: string; url: string; severity: string; vulnerable_versions: string };

const blocking = new Set(['high', 'critical']);
const summaryPath = process.env.GITHUB_STEP_SUMMARY;
const lines = ['## bun audit, all dependencies (report only)', ''];

async function audit(dir: string): Promise<Record<string, Advisory[]> | string> {
  const proc = Bun.spawn(['bun', 'audit', '--json', `--cwd=${dir}`], {
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);

  await proc.exited;

  try {
    const parsed: unknown = JSON.parse(stdout);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, Advisory[]>;
    }
  } catch {
    // Not JSON: the audit itself failed (registry or network error).
  }

  return (stderr || stdout).trim() || `bun audit exited with ${proc.exitCode}`;
}

for (const dir of process.argv.slice(2)) {
  const label = dir === '.' ? 'workspace' : dir;
  const result = await audit(dir);

  if (typeof result === 'string') {
    lines.push(`### ${label}: the audit failed to run`, '', '```', result, '```', '');
    console.log(`::warning::bun audit could not run for ${label}; see the job summary`);
    continue;
  }

  const found = Object.entries(result).flatMap(([pkg, advisories]) =>
    (Array.isArray(advisories) ? advisories : [])
      .filter((advisory) => blocking.has(advisory.severity))
      .map((advisory) => ({ pkg, ...advisory })),
  );

  if (found.length === 0) {
    lines.push(`### ${label}: no high or critical advisories`, '');
    continue;
  }

  lines.push(`### ${label}: ${found.length} high or critical`, '');

  for (const advisory of found) {
    lines.push(
      `- **${advisory.pkg}** ${advisory.vulnerable_versions} (${advisory.severity}): [${advisory.title}](${advisory.url})`,
    );
  }

  lines.push('');
  console.log(
    `::warning::bun audit found ${found.length} high or critical advisories in ${label}; see the job summary`,
  );
}

lines.push(
  'Runtime dependencies are checked by the blocking "Audit runtime dependencies" step. A package',
  'listed here and not there is only used for development, tests or the docs site.',
);

const report = lines.join('\n') + '\n';

console.log(report);

if (summaryPath) {
  // A summary that can't be written must not fail this report-only step.
  await appendFile(summaryPath, report).catch((error: unknown) => {
    console.log(`::warning::could not write the job summary: ${String(error)}`);
  });
}

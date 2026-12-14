import { SQL } from 'bun';

/** A throwaway database on the TEST_PG_URL server, named after the sample. */
export async function createDatabase(serverUrl: string, name: string): Promise<string> {
  const admin = new SQL(serverUrl);

  try {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.unsafe(`create database ${name}`);
  } finally {
    await admin.close();
  }

  const url = new URL(serverUrl);

  url.pathname = `/${name}`;

  return url.href;
}

/** Creates the tables from prisma/schema.prisma with `prisma db push`. */
export async function pushSchema(url: string): Promise<void> {
  const push = Bun.spawn([process.execPath, 'x', 'prisma', 'db', 'push', '--url', url], {
    cwd: `${import.meta.dir}/..`,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  // Read both pipes while it runs, so a full pipe can't stall it, and show both on failure.
  const [stdout, stderr, code] = await Promise.all([
    new Response(push.stdout).text(),
    new Response(push.stderr).text(),
    push.exited,
  ]);

  if (code !== 0) throw new Error(`prisma db push failed (${code}):\n${stdout}\n${stderr}`);
}

export async function dropDatabase(serverUrl: string, name: string): Promise<void> {
  const admin = new SQL(serverUrl);

  try {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
  } finally {
    await admin.close();
  }
}

/** Puts back an environment variable a test changed, or removes it when it wasn't set. */
export function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

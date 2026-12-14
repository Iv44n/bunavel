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

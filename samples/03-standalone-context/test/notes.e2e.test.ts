import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bunavel } from 'bunavel';
import { AppModule } from '../src/app.module';
import { runCommand } from '../src/commands/run-command';
import { NotesService } from '../src/notes/notes.service';
import { NOTES_FILE } from '../src/notes/notes.store';

const main = join(import.meta.dir, '..', 'src', 'main.ts');
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sample-03-'));
  file = join(dir, 'notes.json');
  process.env.NOTES_FILE = file; // read by NotesModule's NOTES_FILE factory
});

afterEach(async () => {
  delete process.env.NOTES_FILE;
  await rm(dir, { recursive: true, force: true });
});

describe('createApplicationContext()', () => {
  test('gives providers and persists on close()', async () => {
    {
      await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });

      expect(ctx.get(NOTES_FILE)).toBe(file);
      expect(runCommand(ctx, ['add', 'buy', 'milk'])).toBe('added #1: buy milk');
      expect(await Bun.file(file).exists()).toBe(false); // not written until close()
    }

    expect(await Bun.file(file).json()).toMatchObject([{ id: 1, text: 'buy milk', done: false }]);

    await using again = await Bunavel.createApplicationContext(AppModule, { logger: false });

    expect(again.get(NotesService).stats()).toEqual({ total: 1, done: 0, open: 1 });
  });

  test('unknown commands throw the usage', async () => {
    await using ctx = await Bunavel.createApplicationContext(AppModule, { logger: false });

    expect(() => runCommand(ctx, ['nope'])).toThrow('usage:');
    expect(() => runCommand(ctx, ['done'])).toThrow('done needs a note id');
    expect(() => runCommand(ctx, ['done', 'abc'])).toThrow('done needs a note id');
  });
});

describe('the CLI process', () => {
  const run = (...args: string[]) =>
    Bun.spawnSync([process.execPath, main, ...args], { env: { ...process.env, NOTES_FILE: file } });

  test('add, done, list and stats across separate processes', () => {
    expect(run('add', 'write the report').stdout.toString()).toBe('added #1: write the report\n');
    expect(run('add', 'ship it').stdout.toString()).toBe('added #2: ship it\n');
    expect(run('done', '1').stdout.toString()).toBe('completed #1\n');
    expect(run('list').stdout.toString()).toBe('[x] #1 write the report\n[ ] #2 ship it\n');
    expect(run('stats').stdout.toString()).toBe('2 notes, 1 done, 1 open\n');
  });

  test('an error exits with code 1', () => {
    const result = run('done', '42');

    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toBe('no note #42\n');
  });
});

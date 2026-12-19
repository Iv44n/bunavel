// repl() in terminal mode (readline line editing on in-memory streams): history kept in a
// file, Ctrl+C, Ctrl+D and Tab completion.
import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule, UsersService } from './fixtures/repl-app';
import { tempDir } from './fixtures/cli-harness';
import { drive } from './fixtures/repl-harness';

const CTRL_C = '\x03';
const CTRL_D = '\x04';
const UP = '\x1b[A';
const { dir, cleanup } = tempDir('bunavel-repl-');
let logs: string[] = [];
const spy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
  logs.push(args.join(' '));
});

afterEach(() => {
  logs = [];
});

afterAll(() => {
  spy.mockRestore();
  cleanup();
});

const open = (historyFile: string | false = false) =>
  drive(AppModule, {
    terminal: true,
    colors: false,
    historyFile,
    logger: false,
    context: { UsersService },
  });

describe('history', () => {
  test('lines are saved oldest first, owner-only, and the next session recalls them', async () => {
    const file = join(dir, 'history-a');
    const first = open(file);

    first.input.write('20 + 1\r');
    await first.waitFor('21');
    first.input.write('"two"\r');
    await first.waitFor('"two"');
    first.input.write('.exit\r');
    await first.done;

    expect(readFileSync(file, 'utf8')).toBe('20 + 1\n"two"\n.exit\n');
    expect(statSync(file).mode & 0o777).toBe(0o600);

    // Up three times: .exit, "two", then 20 + 1.
    const second = open(file);

    second.input.write(`${UP}${UP}${UP}\r`);
    await second.waitFor('21');
    second.input.write(CTRL_D);
    await second.done;
  });

  test('the file keeps the last historySize entries', async () => {
    const file = join(dir, 'history-b');

    writeFileSync(file, 'old1\nold2\nold3\n');
    const d = drive(AppModule, {
      terminal: true,
      colors: false,
      historyFile: file,
      historySize: 2,
    });

    d.input.write('1\r');
    await d.waitFor(/\r?\n1/);
    d.input.write(CTRL_D);
    await d.done;
    expect(readFileSync(file, 'utf8')).toBe('old3\n1\n');
  });

  test('historyFile: false writes nothing', async () => {
    const d = open(false);

    d.input.write('1\r');
    d.input.write(CTRL_D);
    await d.done;
    expect(existsSync(join(process.cwd(), '.bunavel_repl_history'))).toBe(false);
  });
});

describe('keys', () => {
  test('Ctrl+C clears the line being typed', async () => {
    const d = open();

    d.input.write('undefinedThing');
    d.input.write(CTRL_C);
    d.input.write('6 * 7\r');
    await d.waitFor('42');
    d.input.write(CTRL_D);
    await d.done;
    expect(d.text()).not.toContain('ReferenceError');
  });

  test('Ctrl+C on an empty prompt shows how to leave; twice in a row closes the app', async () => {
    const d = open();

    d.input.write(CTRL_C);
    await d.waitFor('press Ctrl+C again');
    d.input.write(CTRL_C);
    await d.done;
    expect(logs).toContain('onApplicationShutdown ran (close)');
  });

  test('Ctrl+C stops waiting for a pending evaluation and the session goes on', async () => {
    const d = open();

    d.input.write('await new Promise(() => {})\r');
    await Bun.sleep(20);
    d.input.write(CTRL_C);
    await d.waitFor('Interrupted');
    d.input.write('"still here"\r');
    await d.waitFor('"still here"');
    d.input.write(CTRL_D);
    await d.done;
  });

  test('Ctrl+D while an evaluation is pending closes the app without waiting', async () => {
    const d = open();

    d.input.write('await new Promise(() => {})\r');
    await Bun.sleep(20);
    d.input.write(CTRL_D);
    await d.done;
    expect(logs).toContain('onApplicationShutdown ran (close)');
  });

  test('Ctrl+D closes the app', async () => {
    const d = open();

    d.input.write(CTRL_D);
    await d.done;
    expect(logs).toContain('onApplicationShutdown ran (close)');
  });

  test('Tab completes a global name and a property path', async () => {
    const d = open();

    // Completion is applied after the key is read: Enter waits for it.
    d.input.write('UsersSer\t');
    await d.waitFor('UsersService');
    d.input.write('\r');
    await d.waitFor('[class UsersService]');
    // A path of names, not calls: completing never runs the app's code.
    d.input.write('const users = get(UsersService)\r"ready"\r');
    await d.waitFor('"ready"');
    d.input.write('users.hel\t');
    await d.waitFor('users.hello');
    d.input.write('\r');
    await d.waitFor('[Function: hello]');
    d.input.write(CTRL_D);
    await d.done;
  });
});

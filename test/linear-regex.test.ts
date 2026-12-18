import { describe, expect, test } from 'bun:test';
import { parseEnvFile } from '../packages/cli/src/utils/env';
import { trimChar } from '../packages/core/src/internal';
import { healthPrefix } from '../packages/health/src/utils/validate-options';
import { parseAddress } from '../packages/mail/src/address/parse-address';
import { normalizeKey } from '../packages/storage/src/utils/normalize-key';
import { otlpSettings } from '../packages/telemetry/src/utils/resolve-options';

// Inputs that made the old regexes backtrack quadratically (seconds at these sizes). The
// bound is loose so a busy runner can't fail it; the returned values are asserted too.
const timed = <T>(run: () => T): { value: T; ms: number } => {
  const start = performance.now();
  const value = run();

  return { value, ms: performance.now() - start };
};

describe('trimChar', () => {
  test('trims the asked side only', () => {
    expect(trimChar('//a/b//', '/')).toBe('a/b');
    expect(trimChar('//a//', '/', 'end')).toBe('//a');
    expect(trimChar('//a//', '/', 'start')).toBe('a//');
    expect(trimChar('////', '/')).toBe('');
    expect(trimChar('', '/')).toBe('');
  });

  test('refuses anything but one character', () => {
    expect(() => trimChar('a://', '://')).toThrow('one character');
    expect(() => trimChar('a', '')).toThrow('one character');
  });
});

describe('linear-time parsing', () => {
  test('a display name padded with spaces', () => {
    expect(parseAddress('  Ann  Lee   <a@x.dev> ', 'to')).toEqual({
      name: 'Ann  Lee',
      address: 'a@x.dev',
    });
    expect(parseAddress(' "Smith, J"  <j@x.dev>', 'to')).toEqual({
      name: 'Smith, J',
      address: 'j@x.dev',
    });
    const { value, ms } = timed(() => parseAddress(`a${' '.repeat(100_000)}b<x`, 'to'));

    expect(value).toHaveProperty('issue');
    expect(ms).toBeLessThan(1000);
  });

  test('storage keys with long slash runs', () => {
    expect(normalizeKey('\\a\\b//')).toBe('a/b');
    const { value, ms } = timed(() =>
      normalizeKey(`${'/'.repeat(200_000)}x${'/'.repeat(200_000)}y/`),
    );

    expect(value).toBe(`x${'/'.repeat(200_000)}y`);
    expect(ms).toBeLessThan(1000);
  });

  test('health path and OTLP endpoint lose trailing slashes', () => {
    expect(healthPrefix({ path: '/health//' })).toBe('/health');
    // The signal-specific variable wins over the option; keep the shell's out of the test.
    const traces = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;

    delete process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;

    try {
      expect(otlpSettings({ endpoint: 'http://c:4318//' }, 'traces').url).toBe(
        'http://c:4318/v1/traces',
      );
    } finally {
      if (traces !== undefined) process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = traces;
    }

    const { value, ms } = timed(() => healthPrefix({ path: `${'/'.repeat(200_000)}x` }));

    expect(value).toBe(`${'/'.repeat(200_000)}x`);
    expect(ms).toBeLessThan(1000);
  });

  test('.env comments after whitespace, and long space runs', () => {
    const parsed = parseEnvFile('A=1 # c\nB=x#y\nC=a \t # c # d\nD=#x\n');

    expect([...parsed].map(([k, v]) => [k, v.value])).toEqual([
      ['A', '1'],
      ['B', 'x#y'],
      ['C', 'a'],
      ['D', '#x'],
    ]);
    expect(parseEnvFile('F=1\rG=2\r\nH=3').get('G')!.value).toBe('2');
    const long = `x${' '.repeat(100_000)}y`;
    const { value, ms } = timed(() => parseEnvFile(`E=${long}\nK=${' '.repeat(100_000)}x\ry\n`));

    expect(value.get('E')!.value).toBe(long);
    expect(value.get('K')!.value).toBe('x');
    expect(ms).toBeLessThan(1000);
  });
});

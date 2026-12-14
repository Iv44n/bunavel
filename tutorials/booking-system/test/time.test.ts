import { describe, expect, test } from 'bun:test';
import { isTimeZone, localDate, localIso } from '../src/common/time';

describe('time zone helpers', () => {
  test('show an instant as local time with the offset of that date', () => {
    expect(localIso(new Date('2027-03-27T08:00:00Z'), 'Europe/Berlin')).toBe(
      '2027-03-27T09:00:00+01:00',
    );
    expect(localIso(new Date('2027-03-28T07:00:00Z'), 'Europe/Berlin')).toBe(
      '2027-03-28T09:00:00+02:00',
    );
    expect(localIso(new Date('2027-07-01T12:00:00Z'), 'Asia/Kolkata')).toBe(
      '2027-07-01T17:30:00+05:30',
    );
    expect(localIso(new Date('2027-01-01T00:00:00Z'), 'UTC')).toBe('2027-01-01T00:00:00+00:00');
  });

  test('the local date can differ from the UTC date', () => {
    expect(localDate(new Date('2027-01-10T20:00:00Z'), 'Pacific/Auckland')).toBe('2027-01-11');
    expect(localDate(new Date('2027-01-10T03:00:00Z'), 'America/Los_Angeles')).toBe('2027-01-09');
  });

  test('accepts IANA names only', () => {
    expect(isTimeZone('Europe/Berlin')).toBe(true);
    expect(isTimeZone('Mars/Olympus_Mons')).toBe(false);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('+02:00')).toBe(false);
    expect(isTimeZone('Etc/GMT-2')).toBe(false);
    expect(isTimeZone('CET')).toBe(false);
    expect(isTimeZone('EST')).toBe(false);
  });
});

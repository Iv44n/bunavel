import { describe, expect, test } from 'bun:test';
import { maxConnections } from '../src/config';
import { errorPage, expectsJson } from '../src/http/error-page';
import { productionAllow } from '../src/http/error.filter';
import { hostOf } from '../src/http/kernel.middleware';
import { pageNumber, pagePath, paginate } from '../src/chirps/paginator';

describe('pageNumber', () => {
  test('falls back to page 1 for anything that is not a positive integer', () => {
    for (const raw of [null, '', 'abc', '0', '-1', '1.5', '18446744073709551616'])
      expect(pageNumber(raw)).toBe(1);
  });

  test('parses and clamps', () => {
    expect(pageNumber('4')).toBe(4);
    expect(pageNumber('+007')).toBe(7);
    expect(pageNumber('99999999999')).toBe(4294967295);
  });
});

describe('paginate', () => {
  const path = pagePath(new URL('http://edge/api/v1/chirps?page=2'));

  test('builds the page path from origin and path, without the query', () => {
    expect(path).toBe('http://edge/api/v1/chirps');
    expect(pagePath(new URL('http://127.0.0.1:18003/'))).toBe('http://127.0.0.1:18003');
  });

  test('a page past the end links back to the last page', () => {
    const page = paginate([], 200, 50, 5, path);

    expect([page.from, page.to, page.last_page, page.next_page_url]).toEqual([null, null, 4, null]);
    expect(page.links[0]).toEqual({
      url: 'http://edge/api/v1/chirps?page=4',
      label: '&laquo; Previous',
      page: 4,
      active: false,
    });
  });

  test('long page lists collapse around the current page', () => {
    const labels = paginate([1], 1000, 10, 50, path).links.map((l) => l.label);

    expect(labels).toEqual([
      '&laquo; Previous',
      '1',
      '2',
      '...',
      '47',
      '48',
      '49',
      '50',
      '51',
      '52',
      '53',
      '...',
      '99',
      '100',
      'Next &raquo;',
    ]);
  });
});

describe('errors', () => {
  test('the HTML pages are the production pages, byte for byte in length', () => {
    expect(Buffer.byteLength(errorPage(404, 'Not Found'))).toBe(3983);
    expect(Buffer.byteLength(errorPage(405, 'Method Not Allowed'))).toBe(4001);
  });

  test('JSON is negotiated from Accept outside API routes', () => {
    const req = (accept?: string) =>
      new Request('http://edge/', { headers: accept ? { accept } : {} });

    expect(expectsJson(req(), true)).toBe(true);
    expect(expectsJson(req(), false)).toBe(false);
    expect(expectsJson(req('application/json'), false)).toBe(true);
    expect(expectsJson(req('text/html, application/json;q=0.9'), false)).toBe(false);
  });
});

test('hostOf strips scheme, port and path', () => {
  expect(hostOf('http://Edge:8000/x')).toBe('edge');
  expect(hostOf('[::1]:8000')).toBe('[::1]');
});

test('Allow lists the methods as the production app does', () => {
  expect(productionAllow('GET, HEAD, OPTIONS')).toBe('GET,HEAD');
  expect(productionAllow('GET, HEAD, POST, OPTIONS')).toBe('GET,HEAD,POST');
});

test('one process gets the whole connection budget', () => {
  expect(maxConnections({})).toBe(10);
  expect(maxConnections({ DB_MAX_CONNECTIONS: '20' })).toBe(20);
  expect(() => maxConnections({ DB_MAX_CONNECTIONS: '0' })).toThrow('DB_MAX_CONNECTIONS');
});

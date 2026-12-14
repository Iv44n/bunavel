import { describe, expect, test } from 'bun:test';
import { displayName } from '../src/files/utils/display-name.util';
import { downloadResponse } from '../src/files/utils/download-response.util';

describe('file names', () => {
  test('displayName keeps the last segment, without control characters', () => {
    expect(displayName('../../etc/passwd')).toBe('passwd');
    expect(displayName('C:\\Users\\ada\\cv.pdf')).toBe('cv.pdf');
    expect(displayName('evil\r\nname.txt')).toBe('evilname.txt');
    expect(displayName('../')).toBe('file');
  });

  test('C1 and bidi controls are removed, so a name displays as it is', () => {
    // U+202E (right-to-left override) would show "cod.exe" as "exe.doc".
    expect(displayName('cod\u202eexe.doc')).toBe('codexe.doc');
    expect(displayName('a\u0085b\u2066c\u200fd.txt')).toBe('abcd.txt');
  });

  test('long names are cut by code points, never inside an emoji', () => {
    const name = displayName(`${'a'.repeat(199)}😀😀.txt`);

    expect(name).toBe(`${'a'.repeat(199)}😀`);
    expect(name.isWellFormed()).toBe(true);
  });

  test('a quote in the name cannot break out of content-disposition', () => {
    const file = {
      id: '1',
      ownerId: 'ada',
      name: 'a"; filename="x.html',
      type: 'text/plain',
      size: 0,
      storageKey: 'k',
      createdAt: '',
    };
    const res = downloadResponse(file, new Response('').body!);

    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="a_; filename=_x.html"; filename*=UTF-8''a%22%3B%20filename%3D%22x.html`,
    );
  });
});

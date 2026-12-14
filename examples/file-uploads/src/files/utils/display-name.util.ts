/**
 * Control characters (C0, DEL, C1) and the invisible marks that reorder text (bidi controls), which
 * could make `invoice.exe` display as `exe.eciovni` or hide part of a name.
 */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * The client's file name, kept only for display and downloads: the last path segment, without
 * hidden characters, at most 200 code points. It never decides where a file is stored.
 */
export function displayName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  const clean = base.replace(HIDDEN, '').trim();

  // By code points, not UTF-16 units, so an emoji at the cut isn't split into half a pair.
  return Array.from(clean).slice(0, 200).join('') || 'file';
}

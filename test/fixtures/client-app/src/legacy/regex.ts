// Never imported by the map writer: regex literals holding backticks around a class that is
// only in a comment. Reading the code as Bun's transpiler leaves it keeps them apart; a
// hand-written comment stripper would see a template string holding `class MiscController`.
export const open = /`/;
// export class MiscController {}
export const close = /`/;
throw new Error('legacy/regex.ts must not be imported');

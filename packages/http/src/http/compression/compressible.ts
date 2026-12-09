/**
 * Content types worth compressing: text, and structured or code formats that are text
 * underneath. Images (except SVG), audio, video, archives and woff/woff2 fonts are already
 * compressed, so they're left alone.
 */
const TEXTUAL =
  /^(?:text\/|application\/(?:json|javascript|ecmascript|xml|xhtml|wasm|graphql|manifest|ld\+json|x-javascript|x-www-form-urlencoded|x-ndjson|ndjson|rtf|x-sh|x-tar|vnd\.ms-fontobject|x-font-ttf|x-font-otf|x-font-opentype|dart|toml|yaml|x-yaml|sql|csv|geo\+json)|image\/(?:svg\+xml|x-icon|vnd\.microsoft\.icon|bmp)|font\/(?:ttf|otf|opentype|collection)|[a-z]+\/[^;]*\+(?:json|xml|yaml|text))/i;

/** The default compression filter: whether `contentType` is worth compressing. */
export function compressible(contentType: string): boolean {
  return TEXTUAL.test(contentType);
}

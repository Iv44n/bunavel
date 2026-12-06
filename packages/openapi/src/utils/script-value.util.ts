/** A value safe to embed in an inline <script>: JSON, with '<' escaped so '</script>' can't close it. */
export const scriptValue = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');

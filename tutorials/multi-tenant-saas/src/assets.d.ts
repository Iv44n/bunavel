// `import schema from './schema.sql' with { type: 'text' }` is a string.
declare module '*.sql' {
  const text: string;

  export default text;
}

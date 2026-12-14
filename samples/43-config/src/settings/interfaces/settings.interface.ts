/** What GET /settings shows: the config without its secrets. */
export interface PublicSettings {
  app: { name: string; env: string; features: string[] };
  db: { host: string; database: string; poolMax: number };
  mail: { from: string; sandbox: boolean };
}

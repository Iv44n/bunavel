import type { Attributes } from '@bunavel/core/internal';

/** What every span of one Bun.sql client says about where its queries go. */
export interface SqlSpanTarget {
  /** `db.system.name`, also the span name until the tracer reads the statement. */
  system: string;
  /** Postgres numbers its placeholders (`$1`); the others write `?`. */
  numbered: boolean;
  /** `db.system.name`, `db.namespace`, `server.address`, `server.port`. */
  attributes: Attributes;
}

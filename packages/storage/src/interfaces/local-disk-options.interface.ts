export interface LocalDiskOptions {
  /** The directory keys live under; created if missing. Relative paths resolve against the working directory. */
  root: string;
  /**
   * Where signed URLs point: an absolute URL (`https://app.example.com/files`) or a path
   * (`/files`, for links within the same origin). Its path is the route `StorageModule`
   * mounts to serve them (or serve them yourself with `disk.serve(req)`). Without `url` and
   * `secret`, `presign()` throws.
   */
  url?: string;
  /** The HMAC key signed URLs carry a signature with: at least 32 characters. Rotating it invalidates every URL issued. */
  secret?: string;
  /** The `name` a `list()` page reports, as S3 reports the bucket. Default `'local'`. */
  name?: string;
}

import type { Disk } from '../interfaces/disk.interface';
import type { StorageDiskConfig } from '../interfaces/storage-options.interface';

export function isDisk(value: StorageDiskConfig): value is Disk {
  const v = value as Partial<Disk>;

  return (
    typeof v.write === 'function' && typeof v.list === 'function' && typeof v.presign === 'function'
  );
}

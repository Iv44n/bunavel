import { STATUS_CODES } from 'node:http';

export function statusDescription(status: string): string {
  if (status === 'default') return 'Default response';

  if (/^\dXX$/.test(status)) {
    return (
      { '1': 'Informational', '2': 'Success', '3': 'Redirect', '4': 'Client error' }[status[0]!] ??
      'Server error'
    );
  }

  return STATUS_CODES[status] ?? 'Response';
}

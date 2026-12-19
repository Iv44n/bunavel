/**
 * A `WWW-Authenticate` value for the Bearer scheme (RFC 6750 section 3). Quotes and
 * backslashes in the values are dropped rather than escaped: they're never needed here, and
 * a value that could break out of its quotes must not reach a header.
 */
export function bearerChallenge(realm?: string, error?: string, description?: string): string {
  const params: string[] = [];

  if (realm !== undefined) params.push(`realm="${clean(realm)}"`);

  if (error !== undefined) params.push(`error="${clean(error)}"`);

  if (description !== undefined) params.push(`error_description="${clean(description)}"`);

  return params.length === 0 ? 'Bearer' : `Bearer ${params.join(', ')}`;
}

// RFC 6750: error_description is %x20-21 / %x23-5B / %x5D-7E.
const clean = (value: string): string => value.replace(/[^\x20\x21\x23-\x5b\x5d-\x7e]/g, '');

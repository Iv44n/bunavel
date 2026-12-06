export class ContractError extends Error {
  override name = 'LockStoreContractError';
}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ContractError(message);
}

export interface LockStoreContractCase {
  name: string;
  run: () => Promise<void>;
}

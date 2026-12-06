import type { InngestFunctionConfig } from './inngest-function-config.interface';

export interface InngestFunctionDef {
  key: string | symbol;
  config: InngestFunctionConfig;
  /** Metadata object of the class that declared it. */
  owner: object;
}

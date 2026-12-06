import { REQUEST, Scope } from '../core.constants';
import type { Token } from '../core.types';
import { createRecord, ModuleRef, type ProviderRecord } from './module-ref';
import { ContainerOverridesLayer } from './overrides';

/** The testing mocker: values for tokens no module provides. */
export abstract class ContainerMocker extends ContainerOverridesLayer {
  /**
   * A record for a token no module provides, from the testing mocker (if any). Not tracked:
   * a mock gets no lifecycle hooks.
   * @internal
   */
  mock(token: Token, from: ModuleRef): ProviderRecord | undefined {
    const mocker = this.overrides?.mocker;
    if (!mocker || token === REQUEST || token === ModuleRef) return undefined;
    let record = this.mocks.get(token);
    if (record) return record;
    const value = mocker(token);
    if (value === undefined) return undefined;
    record = createRecord(token, { provide: token, useValue: value }, from, Scope.DEFAULT);
    record.state = 'done';
    record.instance = value;
    this.mocks.set(token, record);
    return record;
  }
}

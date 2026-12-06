import { LOCAL_DEF } from '../openapi.constants';

/** A pointer into the converted schema's root ('#', '#/properties/a'): not a def or a component. */
export const isRootPointer = (ref: string) =>
  ref === '#' || (ref.startsWith('#/') && !LOCAL_DEF.test(ref) && !ref.startsWith('#/components/'));

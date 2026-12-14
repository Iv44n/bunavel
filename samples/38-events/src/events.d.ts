import type { Adoption, Cat, VetVisit } from './cats/interfaces/cat.interface';

// Registered names get checked payloads in emit(), emitAsync(), on() and @OnEvent().
// Wildcard patterns (cat.*, cat.**) stay untyped: their listeners declare what they expect.
declare module 'bunavel' {
  interface Register {
    events: {
      'cat.created': Cat;
      'cat.adopted': Adoption;
      'cat.vet.checkup': VetVisit;
      'cat.vet.vaccination': VetVisit;
    };
  }
}

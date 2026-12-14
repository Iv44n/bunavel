export interface Cat {
  id: number;
  name: string;
  owner?: string;
}

/** Payload of cat.adopted. */
export interface Adoption {
  cat: Cat;
  owner: string;
}

/** Payload of cat.vet.checkup and cat.vet.vaccination. */
export interface VetVisit {
  cat: Cat;
  vet: string;
}

/** The messages of `hero.proto`, as the handlers and the client see them. */
export interface Hero {
  id: number;
  name: string;
  power: string;
}

export interface HeroById {
  id: number;
}

export interface ListHeroesRequest {
  limit: number;
}

export interface Line {
  text: string;
}

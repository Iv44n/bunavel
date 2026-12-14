export interface Forecast {
  city: string;
  tempC: number;
  sky: string;
  /** When the station produced it. */
  at: string;
}

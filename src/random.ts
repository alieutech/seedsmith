import { AsyncLocalStorage } from "async_hooks";
import { faker as globalFaker, type Faker } from "@faker-js/faker";

/** A town and the region it lies in, kept together within one document */
export interface Place {
  city: string;
  state?: string;
}

/** Where random values come from during one run or factory */
export interface RandomSource {
  faker: Faker;
  /** For free text, which is always English */
  english: Faker;
  /** Known towns; when absent, city and state are picked separately */
  places?: Place[];
  /** Set for languages that put the family name first: what goes between the names */
  familyNameFirst?: string;
  /** Pick first and last names of one sex, for languages where both depend on it */
  matchSex?: boolean;
}

const defaultSource: RandomSource = { faker: globalFaker, english: globalFaker };
const active = new AsyncLocalStorage<RandomSource>();

export const currentSource = (): RandomSource => active.getStore() ?? defaultSource;

/** Runs a function, and everything it awaits, with values from the given source. */
export function withSource<T>(source: RandomSource, run: () => T): T {
  return active.run(source, run);
}

const follow = (pick: (source: RandomSource) => Faker) =>
  new Proxy(globalFaker, {
    get: (_target, key) => (pick(currentSource()) as any)[key],
  });

/** The faker of the current run. Stands in for faker's own global instance. */
export const faker: Faker = follow((source) => source.faker);
export const english: Faker = follow((source) => source.english);

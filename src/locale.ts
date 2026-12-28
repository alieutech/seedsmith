import {
  allLocales,
  base,
  en,
  Faker,
  faker as globalFaker,
  type LocaleDefinition,
} from "@faker-js/faker";
import { gambia } from "./locales/gambia";
import type { Place, RandomSource } from "./random";

/** Your own names and places. Everything left out comes from `base`. */
export interface CustomLocale {
  /** Locale to build on, such as "en_GM" or "fr" (default: "en") */
  base?: string;
  firstNames?: string[] | { female: string[]; male: string[] };
  lastNames?: string[];
  /** Towns, with the region each lies in: city and state then belong together */
  places?: (string | Place)[];
  streets?: string[];
  /** Each `#` becomes a digit: "+220 7## ####" */
  phoneFormats?: string[];
  /** Each `#` becomes a digit */
  zipFormats?: string[];
  companies?: string[];
  country?: string;
  /** Two letters, such as "GM" */
  countryCode?: string;
  currency?: { code: string; name: string; symbol: string };
}

/** A language or country, such as "fr" or "en_GM", or your own names and places */
export type LocaleOption = string | CustomLocale;

const OWN_LOCALES: Record<string, CustomLocale> = { en_GM: gambia };

const LIST_KEYS = ["lastNames", "streets", "phoneFormats", "zipFormats", "companies"] as const;
const KEYS = new Set<string>([
  ...LIST_KEYS,
  "base",
  "firstNames",
  "places",
  "country",
  "countryCode",
  "currency",
]);

/** Every name `locale` accepts */
export function localeNames(): string[] {
  return [...Object.keys(allLocales), ...Object.keys(OWN_LOCALES)]
    .filter((name) => name !== "base")
    .sort();
}

function findLocale(name: string): string {
  const simplify = (s: string) => s.replace(/-/g, "_").toLowerCase();
  const names = localeNames();
  const exact = names.find((n) => simplify(n) === simplify(name));
  if (exact) return exact;
  const [language, region] = simplify(name).split("_");
  const similar = names.filter((n) => {
    const [l, r] = simplify(n).split("_");
    return l === language || (r !== undefined && (r === region || r === language));
  });
  throw new Error(
    `SeedSmith: Unknown locale '${name}'. ` +
      (similar.length
        ? `Did you mean one of: ${similar.join(", ")}?`
        : "Use a language or country such as 'fr', 'en_GM' or 'pt_BR'."),
  );
}

function checkCustom(custom: CustomLocale): void {
  const fail = (key: string, expected: string): never => {
    throw new Error(`SeedSmith: \`locale.${key}\` must be ${expected}.`);
  };
  const isText = (v: unknown) => typeof v === "string" && v.trim() !== "";
  const isTexts = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every(isText);

  for (const key of Object.keys(custom)) {
    if (!KEYS.has(key)) {
      throw new Error(
        `SeedSmith: Unknown key \`locale.${key}\`. Use: ${[...KEYS].join(", ")}.`,
      );
    }
  }
  for (const key of LIST_KEYS) {
    if (custom[key] !== undefined && !isTexts(custom[key])) fail(key, "a list of strings");
  }
  const { firstNames, places, currency } = custom;
  if (firstNames !== undefined && !isTexts(firstNames)) {
    const { female, male } = (firstNames ?? {}) as { female?: unknown; male?: unknown };
    if (!isTexts(female) || !isTexts(male)) {
      fail("firstNames", "a list of strings, or { female, male } with two lists");
    }
  }
  if (places !== undefined) {
    const valid = (p: unknown) =>
      isText(p) ||
      (isText((p as Place)?.city) &&
        ((p as Place).state === undefined || isText((p as Place).state)));
    if (!Array.isArray(places) || !places.length || !places.every(valid)) {
      fail("places", "a list of town names or { city, state } objects");
    }
  }
  for (const key of ["base", "country"] as const) {
    if (custom[key] !== undefined && !isText(custom[key])) fail(key, "a string");
  }
  if (custom.countryCode !== undefined && !/^[A-Z]{2}$/.test(custom.countryCode)) {
    fail("countryCode", 'two capital letters, such as "GM"');
  }
  if (
    currency !== undefined &&
    ![currency?.code, currency?.name, currency?.symbol].every(isText)
  ) {
    fail("currency", "an object with code, name and symbol");
  }
}

const toPlaces = (places: (string | Place)[]): Place[] =>
  places.map((place) => (typeof place === "string" ? { city: place } : place));

// Faker expands {{...}} in patterns, so plain names must not contain any
const literal = (texts: string[]) => texts.map((text) => text.replace(/[{}]/g, ""));

/** Turns plain lists into the shape faker reads, so `faker` in overrides uses them too. */
function toDefinition(custom: CustomLocale): LocaleDefinition {
  const { firstNames, lastNames, streets, phoneFormats, zipFormats, companies } = custom;
  const definition: Record<string, any> = {};

  const person: Record<string, any> = {};
  if (firstNames) {
    const { female, male } = Array.isArray(firstNames)
      ? { female: firstNames, male: firstNames }
      : firstNames;
    const names = { generic: [...new Set([...female, ...male])], female, male };
    person.first_name = names;
    person.middle_name = names;
  }
  if (lastNames) {
    person.last_name = { generic: lastNames };
    person.last_name_pattern = { generic: [{ value: "{{person.last_name.generic}}", weight: 1 }] };
  }
  if (Object.keys(person).length) definition.person = person;

  const location: Record<string, any> = {};
  if (custom.places) {
    const places = toPlaces(custom.places);
    location.city_name = places.map((p) => p.city);
    location.city_pattern = literal(location.city_name);
    const states = [...new Set(places.flatMap((p) => (p.state ? [p.state] : [])))];
    if (states.length) location.state = states;
  }
  if (streets) location.street_pattern = literal(streets);
  if (zipFormats) location.postcode = zipFormats;
  if (custom.country) location.country = [custom.country];
  if (custom.countryCode) {
    const known = base.location?.country_code?.find((c) => c.alpha2 === custom.countryCode);
    location.country_code = [
      known ?? { alpha2: custom.countryCode, alpha3: custom.countryCode, numeric: "000" },
    ];
  }
  if (Object.keys(location).length) definition.location = location;

  if (phoneFormats) {
    definition.phone_number = {
      format: {
        human: phoneFormats,
        national: phoneFormats,
        international: phoneFormats.map((format) => format.replace(/[^+#\d]/g, "")),
      },
    };
  }
  if (companies) definition.company = { name_pattern: literal(companies) };
  else if (lastNames) {
    definition.company = {
      name_pattern: ["& Sons", "Enterprise", "Trading", "Brothers", "Ventures", "Group"].map(
        (ending) => `{{person.last_name.generic}} ${ending}`,
      ),
    };
  }
  if (custom.currency) {
    const known = en.finance?.currency?.find((c) => c.code === custom.currency!.code);
    definition.finance = {
      currency: [{ ...custom.currency, numericCode: known?.numericCode ?? "000" }],
    };
  }
  return definition as LocaleDefinition;
}

const FAMILY_NAME_FIRST: Record<string, string> = { hu: " ", ja: " ", vi: " ", ko: "", zh: "" };

/** Makes the source of random values for a run or factory, seeded when asked to. */
export function createSource(option?: LocaleOption, seed?: number): RandomSource {
  if (seed !== undefined) globalFaker.seed(seed);
  if (option === undefined || option === null) {
    return { faker: globalFaker, english: globalFaker };
  }
  if (typeof option !== "string" && (typeof option !== "object" || Array.isArray(option))) {
    throw new Error(
      "SeedSmith: `locale` must be a name such as 'fr', or an object with your own names and places.",
    );
  }

  const stack: LocaleDefinition[] = [];
  let places: Place[] | undefined;
  const addCustom = (custom: CustomLocale) => {
    checkCustom(custom);
    stack.push(toDefinition(custom));
    places ??= custom.places && toPlaces(custom.places);
  };

  if (typeof option === "object") addCustom(option);
  const name = findLocale(typeof option === "string" ? option : (option.base ?? "en"));
  if (OWN_LOCALES[name]) addCustom(OWN_LOCALES[name]);
  else stack.push((allLocales as Record<string, LocaleDefinition>)[name]);
  const language = name.split("_")[0];
  const parent = (allLocales as Record<string, LocaleDefinition>)[language];
  if (parent && name !== language) stack.push(parent);

  // Own instances, so that two factories with different locales do not mix.
  // Without a seed they follow faker's global one, which a test may have seeded.
  const start = seed ?? globalFaker.number.int();
  const make = (locale: LocaleDefinition[]) => {
    const instance = new Faker({ locale: [...locale, en, base] });
    instance.seed(start);
    return instance;
  };
  return {
    faker: make(stack),
    english: make([]),
    places,
    familyNameFirst: FAMILY_NAME_FIRST[language],
    matchSex: true,
  };
}

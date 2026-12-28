import { faker } from "@faker-js/faker";

/** An exact number, or a range to pick from for each parent */
export type RelationCount = number | { min?: number; max?: number };

/**
 * How many related records each record of a model gets:
 * `{ User: { Post: { min: 3, max: 5 } } }` gives every User 3 to 5 Posts.
 *
 * The inner key is the related model, `Model.field` when that model refers back
 * more than once, or the field on this model that holds the relation.
 */
export type SeedRelations = Record<string, Record<string, RelationCount>>;

export interface CountRange {
  min: number;
  max: number;
}

/** "Every `parent` has this many `child` records", as written in the options */
export interface ChildRule {
  parent: string;
  child: string;
  key: string;
  range: CountRange;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function toRange(value: unknown, label: string): CountRange {
  const given = typeof value === "number" ? { min: value, max: value } : value;
  const known =
    isRecord(given) &&
    Object.keys(given).length > 0 &&
    Object.keys(given).every((key) => key === "min" || key === "max");
  if (known) {
    const max = given.max ?? given.min;
    const min = given.min ?? 0;
    const valid = [min, max].every((n) => Number.isInteger(n) && (n as number) >= 0);
    if (valid && (min as number) <= (max as number)) {
      return { min: min as number, max: max as number };
    }
  }
  throw new Error(
    `SeedSmith: \`${label}\` must be a whole number, or { min, max } with min not above max.`,
  );
}

/** Checks the option's shape and turns every count into a range. */
export function readRelations(
  relations: unknown,
): { parent: string; key: string; range: CountRange }[] {
  if (relations === undefined || relations === null) return [];
  if (!isRecord(relations)) {
    throw new Error("SeedSmith: `relations` must be an object keyed by model name.");
  }
  return Object.entries(relations).flatMap(([parent, entries]) => {
    if (!isRecord(entries)) {
      throw new Error(
        `SeedSmith: \`relations.${parent}\` must be an object keyed by related model.`,
      );
    }
    return Object.entries(entries).map(([key, value]) => ({
      parent,
      key,
      range: toRange(value, `relations.${parent}.${key}`),
    }));
  });
}

export const pickCount = ({ min, max }: CountRange): number =>
  faker.number.int({ min, max });

/** Every model whose number of records follows from `model`, directly or further down */
export function controlledBy(model: string, rules: ChildRule[]): Set<string> {
  const found = new Set<string>();
  const visit = (name: string) => {
    for (const rule of rules) {
      if (rule.parent !== name || found.has(rule.child)) continue;
      found.add(rule.child);
      visit(rule.child);
    }
  };
  visit(model);
  return found;
}

/** Rejects rules that cannot all hold at once. */
export function checkChildRules(rules: ChildRule[]): void {
  const byChild = new Map<string, ChildRule>();
  for (const rule of rules) {
    const label = `relations.${rule.parent}.${rule.key}`;
    if (rule.parent === rule.child) {
      throw new Error(
        `SeedSmith: \`${label}\` would make every ${rule.parent} need more ${rule.child} records without end.`,
      );
    }
    const other = byChild.get(rule.child);
    if (other) {
      throw new Error(
        `SeedSmith: \`${label}\` and \`relations.${other.parent}.${other.key}\` both decide how many ` +
          `'${rule.child}' records there are. Keep one of them.`,
      );
    }
    byChild.set(rule.child, rule);
  }
  for (const rule of rules) {
    if (controlledBy(rule.child, rules).has(rule.child)) {
      throw new Error(
        `SeedSmith: \`relations.${rule.parent}.${rule.key}\` is part of a circle: ` +
          `the number of '${rule.child}' records would depend on itself.`,
      );
    }
  }
}

/** Orders models so that what a model points at, and what decides its number, comes first. */
export function orderModels(
  names: string[],
  dependencies: (name: string) => Iterable<string>,
  rules: ChildRule[],
): string[] {
  const available = new Set(names);
  const ordered: string[] = [];
  const seen = new Set<string>();
  const visit = (name: string) => {
    if (seen.has(name) || !available.has(name)) return;
    seen.add(name);
    rules.filter((r) => r.child === name).forEach((r) => visit(r.parent));
    // A model may point back at records that are created for it later on
    const later = controlledBy(name, rules);
    for (const dependency of dependencies(name)) {
      if (!later.has(dependency)) visit(dependency);
    }
    ordered.push(name);
  };
  names.forEach(visit);

  for (const rule of rules) {
    if (ordered.indexOf(rule.parent) > ordered.indexOf(rule.child)) {
      throw new Error(
        `SeedSmith: \`relations.${rule.parent}.${rule.key}\` cannot be applied, because other relations ` +
          `require '${rule.child}' to be seeded before '${rule.parent}'.`,
      );
    }
  }
  return ordered;
}

/** Up to `count` different elements, in random order. */
export function pickDistinct<T>(pool: readonly T[], count: number): T[] {
  return faker.helpers.arrayElements(pool, Math.min(count, pool.length));
}

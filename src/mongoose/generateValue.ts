import type mongoose from "mongoose";
import { orderDates } from "../dates";
import { english, faker } from "../random";
import type { FieldDescriptor } from "./extractSchema";
import {
  dateForName,
  extendText,
  generateNamedString,
  numberRangeForName,
  type NameContext,
} from "./fieldNames";

// Resolves to null when the referenced model has no documents and cannot be seeded
export type RefResolver = (
  refModel: string,
  /** Whether the document is invalid without it */
  required?: boolean
) => Promise<mongoose.Types.ObjectId | null>;

export interface GenerateOptions extends NameContext {
  /** Leave ref fields unset (used for stubs, to avoid infinite recursion) */
  skipRefs?: boolean;
  warn?: (message: string) => void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Loaded on demand so that Prisma-only projects do not need mongoose installed
function mongooseTypes(): typeof mongoose.Types {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("mongoose").Types;
}

export function setDeep(
  target: Record<string, any>,
  pathStr: string,
  value: any
) {
  const parts = pathStr.split(".");
  let cur: any = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (cur[key] == null || typeof cur[key] !== "object") cur[key] = {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
}

// Best-effort: faker only understands simple patterns, so the result is checked by the caller
function generateStringForPattern(pattern: RegExp): string | undefined {
  const source = pattern.source
    .replace(/^\^/, "")
    .replace(/\$$/, "")
    .replace(/\\d/g, "[0-9]")
    .replace(/\\w/g, "[A-Za-z0-9_]")
    .replace(/\\s/g, " ");
  for (let i = 0; i < 5; i++) {
    try {
      const candidate = faker.helpers.fromRegExp(source);
      if (pattern.test(candidate)) return candidate;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function fitLength(value: string, minLength?: number, maxLength?: number) {
  let out = value;
  // Lengthen text with more text; other values are padded below
  while (minLength !== undefined && out.length < minLength && out.includes(" ")) {
    out = extendText(out);
  }
  if (maxLength !== undefined && out.length > maxLength) {
    out = out.slice(0, maxLength).trimEnd();
  }
  if (minLength !== undefined && out.length < minLength) {
    out += faker.string.alpha(minLength - out.length);
  }
  return out;
}

function generateString(field: FieldDescriptor, ctx: NameContext): string {
  const { minLength, maxLength } = field;
  // Drop the global/sticky flags so repeated test() calls are stateless
  const match = field.match
    ? new RegExp(field.match.source, field.match.flags.replace(/[gy]/g, ""))
    : undefined;

  let value = generateNamedString(field.path, ctx, maxLength);
  // Prefer a value that fits over one that has to be cut
  for (let i = 0; i < 10 && maxLength !== undefined && value.length > maxLength; i++) {
    value = generateNamedString(field.path, ctx, maxLength);
  }
  if (match && !match.test(value)) {
    value = generateStringForPattern(match) ?? value;
  }

  const fitted = fitLength(value, minLength, maxLength);
  return match && match.test(value) && !match.test(fitted) ? value : fitted;
}

function generateNumber(field: FieldDescriptor): number {
  const range = numberRangeForName(field.path);
  let lo = range?.min ?? 0;
  let hi = range?.max ?? 10000;
  const step = range?.step;

  const min = typeof field.min === "number" ? field.min : undefined;
  const max = typeof field.max === "number" ? field.max : undefined;
  if (min !== undefined) lo = min;
  if (max !== undefined) hi = max;
  if (lo > hi) {
    // Only one bound was given and it falls outside the default range
    if (max === undefined) hi = lo + 1000;
    else lo = hi - 1000;
  }

  if (step === undefined && Math.ceil(lo) <= Math.floor(hi)) {
    return faker.number.int({ min: Math.ceil(lo), max: Math.floor(hi) });
  }
  try {
    return faker.number.float({ min: lo, max: hi, multipleOf: step ?? 0.01 });
  } catch {
    // Range is narrower than the step
    return faker.number.float({ min: lo, max: hi });
  }
}

function generateDate(field: FieldDescriptor): Date {
  const min = field.min instanceof Date ? field.min.getTime() : undefined;
  const max = field.max instanceof Date ? field.max.getTime() : undefined;
  if (min === undefined && max === undefined) {
    return dateForName(field.path) ?? faker.date.recent();
  }

  const now = Date.now();
  let to = max ?? Math.max(now, (min as number) + 30 * DAY_MS);
  if (max !== undefined && min === undefined) to = Math.min(now, max);
  const from = Math.max(min ?? to - 30 * DAY_MS, to - 30 * DAY_MS);
  return faker.date.between({ from, to });
}

/** Ids Mongoose does not create itself have to be unique on their own */
async function generateId(
  field: FieldDescriptor,
  resolveRef: RefResolver,
  opts: GenerateOptions
): Promise<any> {
  const constrained =
    field.enumValues ||
    field.ref ||
    field.match ||
    [field.min, field.max, field.minLength, field.maxLength].some(
      (limit) => limit !== undefined
    );
  if (!constrained && field.defaultValue === undefined) {
    const { instance } = field;
    if (instance === "String") return faker.string.uuid();
    if (["Number", "Double", "Int32", "BigInt"].includes(instance)) {
      const id = faker.number.int({ min: 1, max: 2147483647 });
      return instance === "BigInt" ? BigInt(id) : id;
    }
  }
  return generateValue(field, resolveRef, opts);
}

async function generateOne(
  field: FieldDescriptor,
  resolveRef: RefResolver,
  opts: GenerateOptions
): Promise<any> {
  const { instance, enumValues, ref } = field;

  // Refs are usually ObjectIds, but follow the type of the target's _id
  if (ref && !["ObjectId", "ObjectID"].includes(instance)) {
    const id: unknown = await resolveRef(ref, field.required);
    const fits = instance !== "Number" || typeof id === "number";
    if (id !== null && fits) return id;
    if (!field.required) return undefined;
  }

  if (enumValues && enumValues.length) {
    return faker.helpers.arrayElement(enumValues);
  }

  switch (instance) {
    case "String":
      return generateString(field, opts);
    case "Number":
    case "Double":
      return generateNumber(field);
    case "Int32":
      return Math.round(generateNumber(field));
    case "BigInt":
      return BigInt(Math.round(generateNumber(field)));
    case "Boolean":
      return faker.datatype.boolean();
    case "Date":
      return generateDate(field);
    case "ObjectID":
    case "ObjectId": {
      if (!ref) return new (mongooseTypes().ObjectId)();
      const id = await resolveRef(ref, field.required);
      // Required refs get a placeholder id so the document still validates
      return id ?? (field.required ? new (mongooseTypes().ObjectId)() : undefined);
    }
    case "Decimal128":
      return mongooseTypes().Decimal128.fromString(
        String(
          numberRangeForName(field.path)
            ? generateNumber(field)
            : faker.number.float({ min: 0, max: 1000, multipleOf: 0.01 })
        )
      );
    case "Buffer":
      return Buffer.from(faker.string.alphanumeric(16));
    case "UUID":
      return faker.string.uuid();
    case "Mixed":
      return { note: generateNamedString("note"), tag: english.word.noun() };
    case "Embedded":
      return buildDocument(field.fields ?? [], resolveRef, {
        ...opts,
        parents: [...(opts.parents ?? []), ...field.path.split(".")],
      });
    case "Map": {
      const of: FieldDescriptor = field.of ?? {
        path: field.path,
        instance: "String",
      };
      const map: Record<string, any> = {};
      const size = faker.number.int({ min: 1, max: 3 });
      for (let i = 0; i < size; i++) {
        const key = english.word.noun().replace(/[.$]/g, "");
        const val = await generateValue(of, resolveRef, opts);
        if (key && val !== undefined) map[key] = val;
      }
      return map;
    }
    default:
      opts.warn?.(
        `Unsupported type '${instance}' at '${field.path}'. Leaving it unset.`
      );
      return undefined;
  }
}

/**
 * Generates a value for a field. Returns undefined when the field should be left
 * unset (it has a schema default, or it is a ref that cannot be resolved).
 */
export async function generateValue(
  field: FieldDescriptor,
  resolveRef: RefResolver,
  opts: GenerateOptions = {}
): Promise<any> {
  // Let the ORM apply schema defaults itself
  if (field.defaultValue !== undefined) return undefined;
  if (opts.skipRefs && field.ref) return undefined;

  if (!field.isArray) return generateOne(field, resolveRef, opts);

  const item: FieldDescriptor = field.item ?? {
    path: field.path,
    instance: "String",
  };
  // Mongoose treats an empty array as missing for required fields
  const len = faker.number.int({ min: field.required ? 1 : 0, max: 3 });

  if (item.enumValues && item.enumValues.length) {
    const count = Math.min(Math.max(len, 1), item.enumValues.length);
    return faker.helpers.arrayElements(item.enumValues, count);
  }

  const arr: any[] = [];
  for (let i = 0; i < len; i++) {
    // Each item is about someone else
    const val = await generateValue(item, resolveRef, {
      ...opts,
      people: new Map(),
      places: new Map(),
    });
    if (val !== undefined) arr.push(val);
  }
  return arr;
}

/** Generates a top-level field of a document, which may be its _id. */
export function generateField(
  field: FieldDescriptor,
  resolveRef: RefResolver,
  opts: GenerateOptions = {}
): Promise<any> {
  return field.path === "_id"
    ? generateId(field, resolveRef, opts)
    : generateValue(field, resolveRef, opts);
}

export async function buildDocument(
  fields: FieldDescriptor[],
  resolveRef: RefResolver,
  opts: GenerateOptions = {},
  skip?: (path: string) => boolean
): Promise<Record<string, any>> {
  const doc: Record<string, any> = {};
  opts = {
    ...opts,
    people: opts.people ?? new Map(),
    places: opts.places ?? new Map(),
  };
  for (const field of fields) {
    if (skip?.(field.path)) continue;
    let val: any;
    try {
      val = await generateField(field, resolveRef, opts);
    } catch (e: any) {
      throw new Error(
        `Failed to generate value for '${field.path}'. ${e?.message || e}`
      );
    }
    if (val !== undefined) setDeep(doc, field.path, val);
  }
  orderDates(
    fields,
    (path) => path.split(".").reduce<any>((value, key) => value?.[key], doc),
    (path, date) => setDeep(doc, path, date),
  );
  return doc;
}

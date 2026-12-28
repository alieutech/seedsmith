import type mongooseType from "mongoose";
import { faker, withSource } from "./random";
import { createSource, type LocaleOption } from "./locale";
import { ensureNotProduction } from "./utils/envCheck";
import { defaults } from "./config/defaults";
import {
  extractSchema,
  type FieldDescriptor,
  type ModelDescriptor,
} from "./mongoose/extractSchema";
import {
  buildDocument,
  generateField,
  setDeep,
} from "./mongoose/generateValue";
import {
  planMongooseRelations,
  type MongooseChildRule,
} from "./mongoose/relations";
import {
  controlledBy,
  orderModels,
  pickCount,
  pickDistinct,
  type SeedRelations,
} from "./relations";
import { createLogger, type Logger } from "./utils/logger";
import {
  PartialInsertError,
  type SeedAdapter,
  type SeedSession,
} from "./adapters/types";
import {
  createMongooseAdapter,
  MongooseAdapter,
} from "./adapters/mongooseAdapter";
import { findUniqueCollision, isInUniqueIndex } from "./mongoose/uniqueCollision";
import { loadModelsFromDir } from "./project/loadModules";
import {
  applyOverrides,
  isOverridden,
  unknownOverrideKeys,
  validateOverrides,
  type SeedOverrides,
} from "./overrides";

// Tries per document before a failure counts. Unique collisions get more, since
// a value may have to be found among a few that are left.
const MAX_ATTEMPTS = 10;
const MAX_UNIQUE_ATTEMPTS = 50;
const LINK_POOL_LIMIT = 1000;
const REF_POOL_LIMIT = 10000;

function isDuplicateKey(err: any): boolean {
  return err?.code === 11000 || err?.code === "P2002";
}

export interface SeedOptions {
  modelsPath?: string; // Directory of model files (.js or .ts, subfolders included) that register with mongoose
  docsPerModel?: number | Record<string, number>;
  includeModels?: string[];
  excludeModels?: string[];
  dropBeforeSeed?: boolean;
  useTransactions?: boolean;
  seed?: number; // deterministic seeding
  /**
   * Names, places and phone numbers of a language or country, such as "fr" or
   * "en_GM", or lists of your own. Free text stays English.
   */
  locale?: LocaleOption;
  /** Fixed values or functions for specific fields, keyed by model name then field path */
  overrides?: SeedOverrides;
  /**
   * How many related documents each document gets, for example
   * `{ User: { Post: { min: 3, max: 5 } } }`. Replaces `docsPerModel` for those models.
   */
  relations?: SeedRelations;
  /** Generate and validate documents without writing anything; see `samples` in the summary */
  dryRun?: boolean;
  verbose?: boolean;
  logger?: Logger;
  /** Optional adapter for ORM abstraction; defaults to Mongoose adapter */
  adapter?: SeedAdapter;
}

export interface SeedSummary {
  inserted: Record<string, number>;
  durationMs: number;
  /** Set when the run was a dry run: nothing was written */
  dryRun?: boolean;
  /** Dry run only: how many documents were generated per model */
  generated?: Record<string, number>;
  /** Dry run only: the generated documents per model */
  samples?: Record<string, Record<string, any>[]>;
}

function normalizeList(input?: string[] | string): string[] | undefined {
  if (!input) return undefined;
  // An empty list means "no filter"
  if (Array.isArray(input)) return input.length ? input : undefined;
  return String(input)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function collectRefs(fields: FieldDescriptor[], out: Set<string>) {
  for (const field of fields) {
    if (field.ref) out.add(field.ref);
    if (field.item) collectRefs([field.item], out);
    if (field.of) collectRefs([field.of], out);
    if (field.fields) collectRefs(field.fields, out);
  }
}

export async function seedDatabase(
  mongoose: typeof mongooseType,
  options: SeedOptions,
): Promise<SeedSummary> {
  ensureNotProduction();
  const source = createSource(options.locale, options.seed);
  return withSource(source, () => runSeed(mongoose, options));
}

async function runSeed(
  mongoose: typeof mongooseType,
  options: SeedOptions,
): Promise<SeedSummary> {
  const {
    modelsPath,
    docsPerModel = defaults.docsPerModel,
    includeModels,
    excludeModels,
    dropBeforeSeed = defaults.dropBeforeSeed,
    useTransactions = defaults.useTransactions,
    seed = defaults.seed,
    verbose = defaults.verbose,
    logger: userLogger,
  } = options;

  const logger = userLogger ?? createLogger(verbose);
  if (seed !== undefined) {
    logger.info(`Using deterministic seed: ${seed}`);
  }

  const overrides = validateOverrides(options.overrides);
  const dryRun = Boolean(options.dryRun);

  const start = Date.now();
  // Load models if a path is provided
  if (modelsPath) await loadModelsFromDir(modelsPath);

  // Build model map from registered models
  const names = mongoose.modelNames();
  const include = normalizeList(includeModels) ?? names;
  const exclude = new Set(normalizeList(excludeModels) ?? []);
  const targetNames = include.filter((n) => !exclude.has(n));

  const models: Record<string, mongooseType.Model<any>> = {};
  for (const name of targetNames) {
    try {
      // Cast: the generic defaults of Model differ between Mongoose 8 and 9
      models[name] = mongoose.model(name) as mongooseType.Model<any>;
    } catch (e: any) {
      logger.warn(`Model '${name}' not registered with Mongoose. Skipping.`);
    }
  }

  // Prepare descriptors
  const descriptors: Record<string, ModelDescriptor> = {};
  for (const [name, model] of Object.entries(models)) {
    try {
      descriptors[name] = extractSchema(model);
    } catch (e: any) {
      throw new Error(
        `SeedSmith: Failed to extract schema for model '${name}'. ${
          e?.message || e
        }`,
      );
    }
  }

  // Create adapter (use provided or default to Mongoose)
  const adapter: SeedAdapter =
    options.adapter ?? createMongooseAdapter(mongoose);
  // Other adapters keep the rows elsewhere, so refs are looked up and created through them
  const usesMongoose = adapter instanceof MongooseAdapter;

  if (options.relations && !usesMongoose) {
    throw new Error(
      "SeedSmith: `relations` is not available with a custom adapter. For Prisma, use `seedPrisma`.",
    );
  }

  // Wait for Mongoose to finish creating collections and indexes: unique indexes
  // must be in place, and creating them conflicts with an open transaction
  if (usesMongoose && !dryRun) {
    for (const [name, model] of Object.entries(models)) {
      try {
        await model.init();
      } catch (e: any) {
        logger.warn(`Could not create the indexes of '${name}'. ${e?.message || e}`);
      }
    }
  }

  // Start session if transactions enabled
  let session: SeedSession | null = null;
  if (useTransactions && adapter.startSession && !dryRun) {
    session = await adapter.startSession();
  }
  const rawSession: mongooseType.ClientSession | undefined =
    usesMongoose && session && "raw" in session
      ? (session as any).raw
      : undefined;

  const warned = new Set<string>();
  const warnOnce = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    logger.warn(message);
  };
  const genOptions = { warn: warnOnce };

  for (const [name, fields] of Object.entries(overrides ?? {})) {
    const descriptor = descriptors[name];
    if (!descriptor) {
      warnOnce(`Overrides for '${name}' ignored: it is not being seeded.`);
      continue;
    }
    const paths = descriptor.fields.map((f) => f.path);
    for (const key of unknownOverrideKeys(paths, fields)) {
      warnOnce(
        `Override '${name}.${key}' does not match a field in the schema.`,
      );
    }
  }

  const { children: childRules, links: linkRules } = planMongooseRelations(
    options.relations,
    models,
    descriptors,
    overrides,
    warnOnce,
  );
  for (const { child, parent } of childRules) {
    if (typeof docsPerModel === "object" && docsPerModel[child] !== undefined) {
      warnOnce(
        `docsPerModel for '${child}' ignored: \`relations.${parent}\` decides how many there are.`,
      );
    }
  }

  // Documents that had to be created because a required ref needed one
  const extras: Record<string, number> = {};
  // Ids of the documents made in this run, known before they are written
  const madeIds: Record<string, any[]> = {};
  const refsOf = (name: string) => {
    const refs = new Set<string>();
    collectRefs(descriptors[name].fields, refs);
    return refs;
  };
  const linkedModels = new Set<string>([
    ...Object.keys(descriptors).filter((name) => refsOf(name).has(name)),
    ...childRules.flatMap((r) => [r.parent, r.child]),
    ...linkRules.flatMap((r) => [r.model, r.target]),
  ]);
  const assignId = (name: string, doc: Record<string, any>) => {
    if (!usesMongoose || !linkedModels.has(name)) return;
    doc._id ??= new models[name]({})._id;
  };

  // Different documents to link to: those of this run, or else existing ones
  const linkPool = async (target: string): Promise<any[]> => {
    if (madeIds[target]?.length) return madeIds[target];
    const model = models[target] ?? mongoose.models[target];
    if (!model || (dryRun && mongoose.connection?.readyState !== 1)) return [];
    const query = model.find({}, { _id: 1 }).limit(LINK_POOL_LIMIT).lean();
    if (rawSession) query.session(rawSession);
    return ((await query) as any[]).map((d) => d._id);
  };
  const pickLinks = async (
    { model, path, target, range }: (typeof linkRules)[number],
    ownId?: any,
  ) => {
    const pool = (await linkPool(target)).filter((id) => id !== ownId);
    if (pool.length < range.min) {
      warnOnce(
        `'${model}.${path}' should link to at least ${range.min} '${target}' document(s), but there are only ${pool.length}.`,
      );
    }
    return pickDistinct(pool, pickCount(range));
  };

  // Builds one document for a model: generated values first, then its overrides
  const docIndexes = new WeakMap<object, number>();
  const docCounts: Record<string, number> = {};
  const buildFor = async (
    name: string,
    opts: { skipRefs?: boolean } = {},
    owner?: { path: string; id: any },
  ) => {
    const modelOverrides = overrides?.[name];
    const doc = await buildDocument(
      descriptors[name].fields,
      refResolverFor(name),
      { ...genOptions, ...opts, model: name },
      (path) =>
        path === owner?.path ||
        linkRules.some((r) => r.model === name && r.path === path) ||
        isOverridden(path, modelOverrides) ||
        // The id column of another ORM is its own business
        (path === "_id" && !usesMongoose),
    );
    if (owner) setDeep(doc, owner.path, owner.id);
    for (const rule of linkRules) {
      // Links within one model wait until all of its documents exist
      if (rule.model !== name || rule.target === name) continue;
      setDeep(doc, rule.path, await pickLinks(rule));
    }
    const index = docCounts[name] ?? 0;
    docCounts[name] = index + 1;
    docIndexes.set(doc, index);
    await applyOverrides(doc, modelOverrides, { model: name, index });
    assignId(name, doc);
    return doc;
  };

  // Ids that refs can point at. Read once, and again after documents were added.
  const refPools = new Map<string, any[]>();
  const refPool = async (modelName: string, model: mongooseType.Model<any>) => {
    let pool = refPools.get(modelName);
    if (!pool) {
      const sample = model.aggregate([
        { $sample: { size: REF_POOL_LIMIT } },
        { $project: { _id: 1 } },
      ]);
      if (rawSession) sample.session(rawSession);
      pool = (await sample).map((d: any) => d._id) as any[];
      refPools.set(modelName, pool);
    }
    return pool;
  };

  const refSource = {
    fetchRandomId: async (modelName: string) => {
      // In a dry run, link to the documents generated so far
      const generated = dryIds[modelName];
      if (generated && generated.length) {
        return faker.helpers.arrayElement(generated);
      }
      if (!usesMongoose) {
        // A dry run may be offline
        if (dryRun) return null;
        let adapterModel;
        try {
          adapterModel = adapter.getModel(modelName);
        } catch {
          return null; // not registered with the adapter
        }
        return (await adapterModel.randomId(session)) as any;
      }
      // Models outside this run can still be linked to if they already have documents
      const model = models[modelName] ?? mongoose.models[modelName];
      if (!model) return null;
      // A dry run may be offline; only read when there is a connection
      if (dryRun && mongoose.connection?.readyState !== 1) return null;
      const pool = await refPool(modelName, model);
      return pool.length ? faker.helpers.arrayElement(pool) : null;
    },
    createStub: async (modelName: string) => {
      const model = models[modelName];
      const descriptor = descriptors[modelName];
      // Guard: never write to a model that is not part of this run
      if (!model || !descriptor) {
        warnOnce(
          `Ref target '${modelName}' is not being seeded and has no documents. ` +
            `Optional refs to it are left empty; required refs get a placeholder id.`,
        );
        return null;
      }
      // skipRefs avoids infinite recursion on stubs
      const doc = await buildFor(modelName, { skipRefs: true });
      if (dryRun) return (await recordDryDoc(modelName, doc))._id;
      if (!usesMongoose) {
        return (await adapter.getModel(modelName).insertOne(doc, session)) as any;
      }
      refPools.clear();
      extras[modelName] = (extras[modelName] ?? 0) + 1;
      // Pass session to create if available
      const created = await model.create([doc], { session: rawSession });
      const result = Array.isArray(created) ? created[0] : created;
      (madeIds[modelName] ??= []).push(result._id);
      return result._id as mongooseType.Types.ObjectId;
    },
  };
  const needsRef = (name: string, field: FieldDescriptor): boolean =>
    Boolean(field.required) &&
    !isOverridden(field.path, overrides?.[name]) &&
    Boolean(field.ref || field.item?.ref || field.fields?.some((f) => needsRef(name, f)));
  // Finds an id for a ref in a document of the given model. Null leaves it empty.
  const refResolverFor = (name: string) => {
    const later = controlledBy(name, childRules);
    return async (
      refModel: string,
      required?: boolean,
    ): Promise<mongooseType.Types.ObjectId | null> => {
      // Documents that will be created for this one do not exist yet
      if (later.has(refModel)) return null;
      const own = madeIds[refModel];
      if (refModel === name && own?.length) {
        return faker.helpers.arrayElement(own);
      }
      const existing = await refSource.fetchRandomId(refModel);
      // Adapters may use ids such as 0
      if (existing !== null) return existing;
      // The first document of a model cannot point at another one
      if (refModel === name) return null;
      // Nor can an optional ref point at a document that needs others to exist first
      if (!required && descriptors[refModel]?.fields.some((f) => needsRef(refModel, f))) {
        return null;
      }
      return refSource.createStub(refModel);
    };
  };

  // Writes an array of refs once the documents it lists exist
  const setLinks = async (name: string, id: any, path: string, ids: any[]) => {
    if (dryRun) {
      const sample = summary.samples?.[name]?.find((d) => String(d._id) === String(id));
      if (sample) setDeep(sample, path, ids);
      return;
    }
    await models[name].updateOne(
      { _id: id },
      { $set: { [path]: ids } },
      { session: rawSession, timestamps: false },
    );
  };
  const finishLinks = async (name: string, rule?: MongooseChildRule) => {
    if (rule?.backLink) {
      for (const [parentId, ids] of childIds) {
        await setLinks(rule.parent, parentId, rule.backLink, ids);
      }
    }
    for (const link of linkRules) {
      if (link.model !== name || link.target !== name) continue;
      for (const id of madeIds[name] ?? []) {
        await setLinks(name, id, link.path, await pickLinks(link, id));
      }
    }
  };
  let childIds = new Map<any, any[]>();

  const summary: SeedSummary = { inserted: {}, durationMs: 0 };

  // Dry run: validate each document the way a save would, and keep it instead of writing it
  const dryIds: Record<string, mongooseType.Types.ObjectId[]> = {};
  const recordDryDoc = async (name: string, doc: Record<string, any>) => {
    const instance = new models[name](doc);
    try {
      await instance.validate();
    } catch (e: any) {
      throw new Error(`'${name}' would fail validation. ${e?.message || e}`);
    }
    const stored = instance.toObject({ flattenMaps: true });
    (dryIds[name] ??= []).push(stored._id);
    (madeIds[name] ??= []).push(stored._id);
    ((summary.samples ??= {})[name] ??= []).push(stored);
    return stored;
  };
  if (dryRun) {
    summary.dryRun = true;
    summary.generated = {};
    summary.samples = {};
    logger.info("Dry run: nothing will be written.");
  }

  try {
    // Optionally drop collections via adapter
    if (dropBeforeSeed && !dryRun) {
      for (const name of Object.keys(models)) {
        try {
          const adapterModel = adapter.getModel(name);
          await adapterModel.drop(session);
        } catch (e: any) {
          // ignore if collection doesn't exist
          if (e && e.codeName !== "NamespaceNotFound") {
            throw new Error(
              `SeedSmith: Failed to drop collection for '${name}'. ${
                e?.message || e
              }`,
            );
          }
        }
      }
    }

    // Seed each model, referenced models first
    for (const name of orderModels(Object.keys(models), refsOf, childRules)) {
      const descriptor = descriptors[name];

      const countForModel =
        typeof docsPerModel === "number"
          ? docsPerModel
          : (docsPerModel[name] ?? defaults.docsPerModel);
      if (!Number.isInteger(countForModel) || countForModel < 0) {
        throw new Error(
          `SeedSmith: docsPerModel for '${name}' must be a non-negative integer, got ${countForModel}.`,
        );
      }

      // One entry per document: the parent it belongs to, if a relation says so
      const childRule = childRules.find((r) => r.child === name);
      const owners: (any | undefined)[] = childRule
        ? (madeIds[childRule.parent] ?? []).flatMap((id) =>
            Array(pickCount(childRule.range)).fill(id),
          )
        : Array(countForModel).fill(undefined);
      childIds = new Map(
        childRule ? (madeIds[childRule.parent] ?? []).map((id) => [id, []]) : [],
      );

      const docs: Record<string, any>[] = [];
      const earlier = madeIds[name] ?? [];
      const planned: any[] = [...earlier];
      for (const ownerId of owners) {
        let doc: Record<string, any>;
        try {
          doc = await buildFor(
            name,
            {},
            childRule && { path: childRule.path, id: ownerId },
          );
        } catch (e: any) {
          throw new Error(
            `SeedSmith: Failed to generate a document for '${name}'. ${
              e?.message || e
            }`,
          );
        }
        // Recorded one by one so later documents can reference earlier ones
        if (dryRun) {
          const stored = await recordDryDoc(name, doc);
          childIds.get(ownerId)?.push(stored._id);
        } else {
          docs.push(doc);
          if (doc._id !== undefined) planned.push(doc._id);
          madeIds[name] = planned;
        }
      }

      // Ids can change while collisions are resolved, so read them after the insert
      const recordIds = () => {
        refPools.clear(); // some models share a collection
        madeIds[name] = [
          ...earlier,
          ...docs.map((d) => d._id).filter((id) => id !== undefined),
        ];
        docs.forEach((d, i) => childIds.get(owners[i])?.push(d._id));
      };

      if (dryRun) {
        await finishLinks(name, childRule);
        const generated = summary.samples?.[name]?.length ?? 0;
        (summary.generated ??= {})[name] = generated;
        summary.inserted[name] = 0;
        logger.info(`Generated ${generated} document(s) for '${name}' (dry run).`);
        continue;
      }

      // On retry, regenerate the fields that can collide
      const modelOverrides = overrides?.[name];
      const regenerable = descriptor.fields.filter(
        (f) =>
          !isOverridden(f.path, modelOverrides) &&
          f.path !== childRule?.path &&
          (f.path !== "_id" || (usesMongoose && f.defaultValue === undefined)),
      );
      const uniqueFields = regenerable.filter(
        (f) =>
          f.path === "_id" || f.unique || isInUniqueIndex(models[name], f.path),
      );
      const fallbackField = regenerable.find(
        (f) => f.instance === "String" || f.instance === "Number",
      );
      const retryFields = uniqueFields.length
        ? uniqueFields
        : fallbackField
          ? [fallbackField]
          : [];
      const regenerate = async (
        d: Record<string, any>,
        fields: FieldDescriptor[],
      ) => {
        for (const field of fields) {
          const val = await generateField(field, refResolverFor(name), {
            ...genOptions,
            model: name,
          });
          if (val !== undefined) setDeep(d, field.path, val);
        }
        // override functions get another chance to produce a unique value
        await applyOverrides(d, modelOverrides, {
          model: name,
          index: docIndexes.get(d) ?? 0,
        });
      };

      const adapterModel = adapter.getModel(name);
      let inserted = 0;
      if (rawSession) {
        // MongoDB aborts the transaction on a duplicate key, so there is no
        // retrying after the fact: look for collisions before each insert.
        for (const d of docs) {
          for (let attempts = 1; attempts < MAX_UNIQUE_ATTEMPTS; attempts++) {
            const paths = await findUniqueCollision(models[name], d, rawSession);
            if (!paths) break;
            const colliding = regenerable.filter((f) =>
              paths.some((p) => p === f.path || p.startsWith(`${f.path}.`)),
            );
            await regenerate(d, colliding.length ? colliding : retryFields);
          }
          await adapterModel.insertOne(d, session);
          inserted += 1;
        }
        recordIds();
        await finishLinks(name, childRule);
        summary.inserted[name] = inserted;
        logger.info(`Seeded ${inserted} document(s) for '${name}'.`);
        continue;
      }

      // Insert via adapter with retry for uniqueness errors
      const insertWithRetry = async (d: Record<string, any>) => {
        for (let attempts = 1; ; attempts++) {
          try {
            await adapterModel.insertOne(d, session);
            inserted += 1;
            return;
          } catch (err: any) {
            const limit = isDuplicateKey(err) ? MAX_UNIQUE_ATTEMPTS : MAX_ATTEMPTS;
            if (attempts >= limit) throw err;
            // regenerate the colliding fields to try unique again
            await regenerate(d, retryFields);
          }
        }
      };
      try {
        for (;;) {
          try {
            inserted += await adapterModel.insertMany(docs.slice(inserted), session);
            break;
          } catch (e: any) {
            if (!(e instanceof PartialInsertError) || !isDuplicateKey(e.cause)) throw e;
            // Give the one that collided new values, then go on with the rest
            inserted += e.insertedCount;
            await insertWithRetry(docs[inserted]);
            if (inserted === docs.length) break;
          }
        }
        if (inserted < docs.length) {
          logger.warn(
            `Only ${inserted} of ${docs.length} document(s) were inserted for '${name}'; the others were skipped as duplicates.`,
          );
        }
      } catch (e: any) {
        logger.warn(
          `Batch insert failed for '${name}'. Falling back to individual inserts. ${
            e?.message || e
          }`,
        );
        // Documents written before the failure must not be inserted twice
        if (e instanceof PartialInsertError) inserted += e.insertedCount;
        for (const d of docs.slice(inserted)) await insertWithRetry(d);
      }

      recordIds();
      await finishLinks(name, childRule);
      summary.inserted[name] = inserted;
      logger.info(`Seeded ${inserted} document(s) for '${name}'.`);
    }

    for (const [name, count] of Object.entries(extras)) {
      summary.inserted[name] = (summary.inserted[name] ?? 0) + count;
    }

    if (session) await session.commit();
  } catch (err) {
    // A failed commit may already have ended the transaction; report the first error
    if (session) await session.abort().catch(() => {});
    const message =
      err && (err as any).message ? (err as any).message : String(err);
    throw new Error(`SeedSmith: Seeding failed. ${message}`);
  } finally {
    if (session) await session.end();
    summary.durationMs = Date.now() - start;
  }

  return summary;
}

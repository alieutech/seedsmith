import { withSource } from "../random";
import { createSource, type LocaleOption } from "../locale";
import { ensureNotProduction } from "../utils/envCheck";
import { defaults } from "../config/defaults";
import { createLogger, type Logger } from "../utils/logger";
import type { PrismaClientLike } from "../adapters/prismaAdapter";
import type { SeedSummary } from "../seed";
import { validateOverrides, type SeedOverrides } from "../overrides";
import {
  planModels,
  type PrismaDatamodel,
  type PrismaModelPlan,
} from "./datamodel";
import { createRowEngine } from "./engine";
import { planPrismaRelations } from "./relations";
import {
  orderModels,
  pickCount,
  pickDistinct,
  type SeedRelations,
} from "../relations";
import { resolveDatamodel } from "./schemaText";

export interface PrismaSeedOptions {
  /**
   * The Prisma schema description, such as `Prisma.dmmf.datamodel`. If omitted, or if
   * Prisma left details out of it, SeedSmith reads the schema from the client instance.
   */
  datamodel?: PrismaDatamodel;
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
  /** Fixed values or functions for specific fields, keyed by model name then field name */
  overrides?: SeedOverrides;
  /**
   * How many related rows each row gets, for example
   * `{ User: { posts: { min: 3, max: 5 } } }`. Replaces `docsPerModel` for one-to-many
   * relations, and sets the number of links for many-to-many ones.
   */
  relations?: SeedRelations;
  /**
   * Generate rows without writing anything; see `samples` in the summary.
   * Existing rows are still read so relations can point at them, and keys the
   * database would generate are shown as placeholders.
   */
  dryRun?: boolean;
  verbose?: boolean;
  logger?: Logger;
}

const TRANSACTION_TIMEOUT_MS = 10 * 60 * 1000;

export async function seedPrisma(
  prisma: PrismaClientLike,
  options: PrismaSeedOptions = {},
): Promise<SeedSummary> {
  ensureNotProduction();
  const source = createSource(options.locale, options.seed);
  return withSource(source, () => runSeed(prisma, options));
}

async function runSeed(
  prisma: PrismaClientLike,
  options: PrismaSeedOptions,
): Promise<SeedSummary> {
  const {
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
  const datamodel = resolveDatamodel(prisma, options.datamodel);

  const warned = new Set<string>();
  const warnOnce = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    logger.warn(message);
  };

  const plans = new Map(
    planModels(datamodel, warnOnce).map((plan) => [plan.name, plan]),
  );
  const exclude = new Set(excludeModels ?? []);
  const targetNames = (
    includeModels?.length ? includeModels : [...plans.keys()]
  ).filter(
    (name) => !exclude.has(name),
  );
  const targets: PrismaModelPlan[] = [];
  for (const name of targetNames) {
    const plan = plans.get(name);
    if (plan) targets.push(plan);
    else logger.warn(`Model '${name}' not found in the Prisma schema. Skipping.`);
  }
  const included = new Set(targets.map((p) => p.name));

  for (const [name, fields] of Object.entries(overrides ?? {})) {
    const plan = plans.get(name);
    if (!plan || !included.has(name)) {
      warnOnce(`Overrides for '${name}' ignored: it is not being seeded.`);
      continue;
    }
    for (const key of Object.keys(fields)) {
      if (!plan.fieldNames.includes(key)) {
        warnOnce(
          `Override '${name}.${key}' does not match a field in the schema.`,
        );
      }
    }
  }
  const { children: childRules, links: linkRules } = planPrismaRelations(
    options.relations,
    plans,
    included,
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
  const ordered = orderModels(
    targets.map((plan) => plan.name),
    (name) => plans.get(name)!.relations.map((rel) => rel.target),
    childRules,
  ).map((name) => plans.get(name)!);

  const summary: SeedSummary = { inserted: {}, durationMs: 0 };

  const run = async (client: any) => {
    // Rows made in this run, per model
    const made: Record<string, Record<string, any>[]> = {};
    const { delegateFor, insertRow, keyRows, connect } = createRowEngine({
      client,
      plans,
      canCreate: (model) => included.has(model),
      overrides,
      counters: {},
      simulate: dryRun,
      // In a dry run with dropBeforeSeed, the seeded tables count as empty
      startsEmpty: (model) => dryRun && dropBeforeSeed && included.has(model),
      onStub: (model, row) => {
        (made[model] ??= []).push(row);
        summary.inserted[model] = (summary.inserted[model] ?? 0) + 1;
      },
      onSimulated: (model, row) => {
        ((summary.samples ??= {})[model] ??= []).push(row);
      },
    });

    if (dropBeforeSeed && !dryRun) {
      // Delete dependents first so foreign keys stay valid
      for (const plan of [...ordered].reverse()) {
        try {
          await delegateFor(plan).deleteMany({});
        } catch (e: any) {
          throw new Error(
            `Failed to clear '${plan.name}'. ${e?.message || e}`,
          );
        }
      }
    }

    for (const plan of ordered) {
      const countForModel =
        typeof docsPerModel === "number"
          ? docsPerModel
          : (docsPerModel[plan.name] ?? defaults.docsPerModel);
      if (!Number.isInteger(countForModel) || countForModel < 0) {
        throw new Error(
          `docsPerModel for '${plan.name}' must be a non-negative integer, got ${countForModel}.`,
        );
      }

      // One entry per row: the parent it belongs to, if a relation says so
      const childRule = childRules.find((r) => r.child === plan.name);
      const owners: (Record<string, any> | undefined)[] = childRule
        ? (made[childRule.parent] ?? []).flatMap((row) =>
            Array(pickCount(childRule.range)).fill(row),
          )
        : Array(countForModel).fill(undefined);

      let inserted = 0;
      for (const owner of owners) {
        let created;
        try {
          created = await insertRow(
            plan,
            0,
            undefined,
            childRule && owner
              ? { relation: childRule.relation, row: owner }
              : undefined,
          );
        } catch (e: any) {
          throw new Error(
            `Failed to insert into '${plan.name}'. ${e?.message || e}`,
          );
        }
        if (!created && owner) {
          warnOnce(
            `Some '${childRule!.parent}' rows got fewer '${plan.name}' rows than asked for: ` +
              `could not generate more that satisfy its unique constraints.`,
          );
          continue;
        }
        if (!created) {
          logger.warn(
            `Stopped seeding '${plan.name}' after ${inserted} row(s): could not generate a row that satisfies its unique constraints.`,
          );
          break;
        }
        (made[plan.name] ??= []).push(created);
        inserted++;
      }

      summary.inserted[plan.name] =
        (summary.inserted[plan.name] ?? 0) + inserted;
      logger.info(
        dryRun
          ? `Generated ${inserted} row(s) for '${plan.name}' (dry run).`
          : `Seeded ${inserted} row(s) for '${plan.name}'.`,
      );
    }

    for (const { plan, list, target, range, explicit } of linkRules) {
      const own = made[target.name];
      const pool = own?.length ? own : await keyRows(target.name);
      for (const row of made[plan.name] ?? []) {
        const others = pool.filter((r) => r !== row);
        if (explicit && others.length < range.min) {
          warnOnce(
            `'${plan.name}.${list.name}' should link to at least ${range.min} '${target.name}' row(s), but there are only ${others.length}.`,
          );
        }
        const picked = pickDistinct(others, pickCount(range));
        if (!picked.length) continue;
        try {
          await connect(plan, row, list.name, target, picked);
        } catch (e: any) {
          throw new Error(
            `Failed to link '${plan.name}.${list.name}'. ${e?.message || e}`,
          );
        }
      }
    }
  };

  if (dryRun) {
    summary.dryRun = true;
    summary.samples = {};
    logger.info("Dry run: nothing will be written.");
  }

  try {
    if (useTransactions && !dryRun) {
      await (prisma.$transaction as any)(run, {
        timeout: TRANSACTION_TIMEOUT_MS,
      });
    } else {
      await run(prisma);
    }
  } catch (err) {
    const message =
      err && (err as any).message ? (err as any).message : String(err);
    throw new Error(`SeedSmith: Seeding failed. ${message}`);
  } finally {
    summary.durationMs = Date.now() - start;
  }

  if (dryRun) {
    summary.generated = summary.inserted;
    summary.inserted = Object.fromEntries(
      Object.keys(summary.generated).map((name) => [name, 0]),
    );
  }

  return summary;
}

import { faker } from "@faker-js/faker";
import {
  PartialInsertError,
  type SeedAdapter,
  type SeedAdapterModel,
  type SeedSession,
} from "./types";

/**
 * Type for Prisma Client instance.
 * We use a loose type to avoid requiring @prisma/client as a dependency.
 */
export interface PrismaClientLike {
  $transaction: <T>(fn: (tx: any) => Promise<T>) => Promise<T>;
  [modelName: string]: any;
}

/**
 * Configuration for a Prisma model to enable seeding.
 */
export interface PrismaModelConfig {
  /** The Prisma model name (e.g., "user", "post") - must match Prisma delegate name (lowercase) */
  name: string;
  /** The primary key field name (default: "id") */
  idField?: string;
}

const TRANSACTION_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Holds a Prisma interactive transaction open as a SeedSession.
 * Prisma commits when the $transaction callback returns and rolls back when it
 * throws, so the callback waits here until the session is committed or aborted.
 */
class PrismaSession implements SeedSession {
  private settled = false;

  private constructor(
    /** The transaction client; every read and write in the session goes through it */
    readonly client: any,
    private finish: (error?: Error) => void,
    private done: Promise<unknown>,
  ) {}

  static start(prisma: PrismaClientLike): Promise<PrismaSession> {
    return new Promise((resolve, reject) => {
      let finish!: (error?: Error) => void;
      const finished = new Promise<void>((commit, rollback) => {
        finish = (error) => (error ? rollback(error) : commit());
      });
      const done: Promise<unknown> = Promise.resolve().then(() =>
        (prisma.$transaction as any)(
          async (tx: any) => {
            resolve(new PrismaSession(tx, finish, done));
            await finished;
          },
          { timeout: TRANSACTION_TIMEOUT_MS },
        ),
      );
      // Only matters if the transaction never started; later failures surface in commit()
      done.catch(reject);
    });
  }

  async commit(): Promise<void> {
    if (!this.settled) {
      this.settled = true;
      this.finish();
    }
    await this.done;
  }

  async abort(): Promise<void> {
    if (this.settled) return;
    this.settled = true;
    this.finish(new Error("Seeding was aborted"));
    // Rejects with the error above once the rollback is complete
    await this.done.catch(() => {});
  }

  async end(): Promise<void> {
    await this.abort();
  }
}

/**
 * Wraps a Prisma model delegate as a SeedAdapterModel.
 */
class PrismaAdapterModel<ID = string | number> implements SeedAdapterModel<ID> {
  readonly name: string;
  private idField: string;

  constructor(
    private prisma: PrismaClientLike,
    private modelName: string,
    idField: string = "id",
  ) {
    this.name = modelName;
    this.idField = idField;
  }

  // The model's delegate on the client, or on the transaction when there is one
  private delegate(session?: SeedSession | null): any {
    const client = session instanceof PrismaSession ? session.client : this.prisma;
    const delegate = client[this.modelName];
    if (!delegate) {
      throw new Error(
        `Prisma model '${this.modelName}' not found. Make sure the model name matches your Prisma schema (usually lowercase).`,
      );
    }
    return delegate;
  }

  async estimatedCount(): Promise<number> {
    return this.delegate().count();
  }

  async randomId(session?: SeedSession | null): Promise<ID | null> {
    const delegate = this.delegate(session);
    const count = await delegate.count();
    if (count === 0) return null;

    const record = await delegate.findFirst({
      skip: faker.number.int({ min: 0, max: count - 1 }),
      select: { [this.idField]: true },
    });
    return record?.[this.idField] ?? null;
  }

  async insertMany(
    docs: Record<string, any>[],
    session?: SeedSession | null,
  ): Promise<number> {
    const delegate = this.delegate(session);
    try {
      // Prisma's createMany doesn't return created records, just count
      // Note: createMany has limitations (no nested creates, not all DBs support it)
      const result = await delegate.createMany({
        data: docs,
        skipDuplicates: true,
      });
      return result.count;
    } catch (e: any) {
      // The database rejected the batch. In a transaction it may refuse everything
      // that follows, so report this error rather than the ones it would cause.
      if (session && e?.code) {
        throw new PartialInsertError(e?.message || String(e), 0, e);
      }
    }

    // Fallback to individual creates if createMany fails (e.g., SQLite has no skipDuplicates)
    let inserted = 0;
    for (const doc of docs) {
      try {
        await delegate.create({ data: doc });
      } catch (e: any) {
        // The caller decides whether to retry the remaining rows
        throw new PartialInsertError(e?.message || String(e), inserted, e);
      }
      inserted++;
    }
    return inserted;
  }

  async insertOne(
    doc: Record<string, any>,
    session?: SeedSession | null,
  ): Promise<ID> {
    const created = await this.delegate(session).create({
      data: doc,
      select: { [this.idField]: true },
    });
    return created[this.idField];
  }

  async drop(session?: SeedSession | null): Promise<void> {
    // Prisma doesn't have a direct "drop" - use deleteMany
    // For a true drop, you'd need raw SQL: prisma.$executeRaw`TRUNCATE TABLE ...`
    await this.delegate(session).deleteMany({});
  }
}

/**
 * Prisma adapter configuration options.
 */
export interface PrismaAdapterOptions {
  /**
   * List of model configurations.
   * Each model must be registered for the adapter to seed it.
   */
  models?: PrismaModelConfig[];
  /** Default ID field name for all models (default: "id") */
  defaultIdField?: string;
}

/**
 * Creates a SeedAdapter from a Prisma Client instance.
 *
 * @example
 * ```ts
 * import { PrismaClient } from '@prisma/client';
 * import { createPrismaAdapter } from '@alieutech/seedsmith';
 *
 * const prisma = new PrismaClient();
 * const adapter = createPrismaAdapter(prisma, {
 *   models: [
 *     { name: 'user' },
 *     { name: 'post' },
 *   ]
 * });
 *
 * // Pass the adapter to seedDatabase via the `adapter` option
 * ```
 */
export class PrismaAdapter<ID = string | number> implements SeedAdapter<ID> {
  private modelConfigs: Map<string, PrismaModelConfig> = new Map();
  private modelCache: Map<string, PrismaAdapterModel<ID>> = new Map();
  private defaultIdField: string;

  constructor(
    private prisma: PrismaClientLike,
    options: PrismaAdapterOptions = {},
  ) {
    this.defaultIdField = options.defaultIdField ?? "id";

    if (options.models) {
      for (const config of options.models) {
        this.registerModel(config);
      }
    }
  }

  /**
   * Register a model for seeding.
   * @param config - Model configuration
   * @returns this (for chaining)
   */
  registerModel(config: PrismaModelConfig): this {
    this.modelConfigs.set(config.name, config);
    return this;
  }

  listModels(): string[] {
    return Array.from(this.modelConfigs.keys());
  }

  getModel(name: string): SeedAdapterModel<ID> {
    let cached = this.modelCache.get(name);
    if (!cached) {
      // Mongoose model names are usually PascalCase ("User") while Prisma
      // delegates are camelCase ("user"), so accept either form.
      const config =
        this.modelConfigs.get(name) ??
        this.modelConfigs.get(name.charAt(0).toLowerCase() + name.slice(1));
      if (!config) {
        throw new Error(
          `Model '${name}' not registered with PrismaAdapter. ` +
            `Call adapter.registerModel({ name: '${name}' }) first, or include it in the models option.`,
        );
      }
      cached = new PrismaAdapterModel<ID>(
        this.prisma,
        config.name,
        config.idField ?? this.defaultIdField,
      );
      this.modelCache.set(name, cached);
    }
    return cached;
  }

  async startSession(): Promise<SeedSession> {
    return PrismaSession.start(this.prisma);
  }
}

/**
 * Factory function to create a Prisma adapter.
 *
 * @param prisma - Prisma Client instance
 * @param options - Adapter configuration
 */
export function createPrismaAdapter<ID = string | number>(
  prisma: PrismaClientLike,
  options: PrismaAdapterOptions = {},
): PrismaAdapter<ID> {
  return new PrismaAdapter<ID>(prisma, options);
}

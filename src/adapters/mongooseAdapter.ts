import type mongoose from "mongoose";
import { canInsertInBulk } from "../mongoose/bulk";
import { faker } from "../random";
import {
  PartialInsertError,
  type SeedAdapter,
  type SeedAdapterModel,
  type SeedSession,
} from "./types";

const BULK_SIZE = 500;

/**
 * Wraps a Mongoose ClientSession as a SeedSession.
 */
class MongooseSession implements SeedSession {
  constructor(private session: mongoose.ClientSession) {}

  async commit(): Promise<void> {
    await this.session.commitTransaction();
  }

  async abort(): Promise<void> {
    await this.session.abortTransaction();
  }

  end(): void {
    this.session.endSession();
  }

  /** Access the underlying Mongoose session for passing to model operations */
  get raw(): mongoose.ClientSession {
    return this.session;
  }
}

export async function fetchRandomId(
  model: mongoose.Model<any>,
  rawSession?: mongoose.ClientSession,
): Promise<mongoose.Types.ObjectId | null> {
  // Inside a transaction, read through the session so uncommitted documents are visible
  const count = rawSession
    ? await model.countDocuments({}).session(rawSession)
    : model.baseModelName
      ? await model.countDocuments({}) // shares its collection with other models
      : await model.estimatedDocumentCount();
  if (count === 0) return null;
  const skip = faker.number.int({ min: 0, max: Math.max(0, count - 1) });
  const query = model.findOne({}, { _id: 1 }).skip(skip).lean();
  if (rawSession) query.session(rawSession);
  const doc: any = await query;
  return doc?._id ?? null;
}

/**
 * Wraps a Mongoose Model as a SeedAdapterModel.
 */
class MongooseAdapterModel implements SeedAdapterModel<mongoose.Types.ObjectId> {
  readonly name: string;

  constructor(private model: mongoose.Model<any>) {
    this.name = model.modelName;
  }

  async estimatedCount(): Promise<number> {
    return this.model.estimatedDocumentCount();
  }

  async randomId(
    session?: SeedSession | null,
  ): Promise<mongoose.Types.ObjectId | null> {
    return fetchRandomId(
      this.model,
      session instanceof MongooseSession ? session.raw : undefined,
    );
  }

  async insertMany(
    docs: Record<string, any>[],
    session?: SeedSession | null,
  ): Promise<number> {
    const mongooseSession =
      session && session instanceof MongooseSession ? session.raw : undefined;
    let inserted = 0;
    if (docs.length > 1 && canInsertInBulk(this.model)) {
      while (inserted < docs.length) {
        const chunk = docs.slice(inserted, inserted + BULK_SIZE);
        try {
          await this.model.insertMany(chunk, { session: mongooseSession });
        } catch (e: any) {
          // In order, so the ones before the failure are written and the rest are not
          const written = e?.insertedDocs?.length ?? e?.result?.insertedCount ?? 0;
          throw new PartialInsertError(e?.message || String(e), inserted + written, e);
        }
        inserted += chunk.length;
      }
      return inserted;
    }
    // One at a time, so that save hooks run in order and we can report exactly
    // how many documents were written if one of them fails.
    for (const doc of docs) {
      try {
        await this.model.create([doc], { session: mongooseSession });
      } catch (e: any) {
        throw new PartialInsertError(e?.message || String(e), inserted, e);
      }
      inserted++;
    }
    return inserted;
  }

  async insertOne(
    doc: Record<string, any>,
    session?: SeedSession | null,
  ): Promise<mongoose.Types.ObjectId> {
    const mongooseSession =
      session && session instanceof MongooseSession ? session.raw : undefined;
    const created = await this.model.create([doc], {
      session: mongooseSession,
    });
    const result = Array.isArray(created) ? created[0] : created;
    return result._id as mongoose.Types.ObjectId;
  }

  // Empties the collection rather than dropping it, which would lose its indexes
  async drop(session?: SeedSession | null): Promise<void> {
    const mapping = (this.model.schema as any).discriminatorMapping;
    // A discriminator shares its collection with other models
    const filter =
      mapping && !mapping.isRoot ? { [mapping.key]: mapping.value } : {};
    // Straight to the collection, so that middleware cannot change the outcome
    await this.model.collection.deleteMany(filter, {
      session: session instanceof MongooseSession ? session.raw : undefined,
    });
  }
}

/**
 * Creates a SeedAdapter from a Mongoose connection/instance.
 */
export class MongooseAdapter implements SeedAdapter<mongoose.Types.ObjectId> {
  private modelCache: Map<string, MongooseAdapterModel> = new Map();

  constructor(private mongooseInstance: typeof mongoose) {}

  listModels(): string[] {
    return this.mongooseInstance.modelNames();
  }

  getModel(name: string): SeedAdapterModel<mongoose.Types.ObjectId> {
    let cached = this.modelCache.get(name);
    if (!cached) {
      // Cast: the generic defaults of Model differ between Mongoose 8 and 9
      const model = this.mongooseInstance.model(name) as mongoose.Model<any>;
      cached = new MongooseAdapterModel(model);
      this.modelCache.set(name, cached);
    }
    return cached;
  }

  async startSession(): Promise<SeedSession> {
    const session = await this.mongooseInstance.startSession();
    session.startTransaction();
    return new MongooseSession(session);
  }
}

/**
 * Factory function for convenience.
 */
export function createMongooseAdapter(
  mongooseInstance: typeof mongoose,
): SeedAdapter<mongoose.Types.ObjectId> {
  return new MongooseAdapter(mongooseInstance);
}

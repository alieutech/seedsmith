import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import {
  seedDatabase,
  createPrismaAdapter,
  PartialInsertError,
  type SeedAdapter,
} from "../src";

jest.setTimeout(120000);

const { Schema } = mongoose;

function collectingLogger() {
  const warnings: string[] = [];
  return {
    warnings,
    info() {},
    warn: (...args: any[]) => void warnings.push(args.join(" ")),
    error() {},
    debug() {},
  };
}

describe("refs, ordering and transactions", () => {
  let replSet: MongoMemoryReplSet;
  let Author: mongoose.Model<any>;
  let Book: mongoose.Model<any>;

  beforeAll(async () => {
    // A replica set is needed for transactions
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(replSet.getUri("refs_db"));
    process.env.NODE_ENV = "test";

    // Book is registered first on purpose: Author must still be seeded before it
    Book = mongoose.model(
      "Book",
      new Schema({
        title: String,
        author: { type: Schema.Types.ObjectId, ref: "Author", required: true },
        editor: { type: Schema.Types.ObjectId, ref: "Author" },
        reviewers: [{ type: Schema.Types.ObjectId, ref: "Author" }],
      }),
    );
    Author = mongoose.model(
      "Author",
      new Schema({
        email: { type: String, required: true, unique: true },
        name: String,
      }),
    );
    await Author.init();
    await Book.createCollection();
  });

  beforeEach(async () => {
    await Author.deleteMany({});
    await Book.deleteMany({});
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });

  async function expectBooksLinked() {
    const authorIds = (await Author.find().lean()).map((a) => String(a._id));
    const books = await Book.find().lean();
    for (const book of books) {
      expect(authorIds).toContain(String(book.author));
      book.reviewers.forEach((r: any) =>
        expect(authorIds).toContain(String(r)),
      );
    }
    return books;
  }

  it("seeds referenced models first, without creating stubs", async () => {
    const summary = await seedDatabase(mongoose, {
      includeModels: ["Book", "Author"],
      docsPerModel: 6,
      seed: 3,
      logger: collectingLogger(),
    });
    expect(summary.inserted).toEqual({ Author: 6, Book: 6 });
    expect(await Author.countDocuments()).toBe(6);
    const books = await expectBooksLinked();
    expect(new Set(books.map((b) => String(b.author))).size).toBeGreaterThan(1);
  });

  it("links to existing documents of a model outside the run", async () => {
    const existing = await Author.create({ email: "a@example.com" });
    await seedDatabase(mongoose, {
      includeModels: ["Book"],
      docsPerModel: 3,
      logger: collectingLogger(),
    });
    expect(await Author.countDocuments()).toBe(1);
    const books = await Book.find().lean();
    books.forEach((b) => expect(String(b.author)).toBe(String(existing._id)));
  });

  it("warns and leaves optional refs empty when the target is outside the run and empty", async () => {
    const logger = collectingLogger();
    await seedDatabase(mongoose, {
      includeModels: ["Book"],
      docsPerModel: 3,
      logger,
    });
    expect(await Author.countDocuments()).toBe(0);
    expect(logger.warnings.filter((w) => /Ref target 'Author'/.test(w))).toHaveLength(1);
    const books = await Book.find().lean();
    expect(books).toHaveLength(3);
    for (const book of books) {
      expect(book.author).toBeDefined(); // required: placeholder id
      expect(book.editor).toBeUndefined();
      expect(book.reviewers).toEqual([]);
    }
  });

  it("commits a transaction without duplicating referenced documents", async () => {
    const logger = collectingLogger();
    const summary = await seedDatabase(mongoose, {
      includeModels: ["Author", "Book"],
      docsPerModel: 5,
      useTransactions: true,
      logger,
    });
    expect(summary.inserted).toEqual({ Author: 5, Book: 5 });
    expect(logger.warnings).toEqual([]);
    expect(await Author.countDocuments()).toBe(5);
    expect(await Book.countDocuments()).toBe(5);
    await expectBooksLinked();
  });

  it("rolls back the transaction when seeding fails", async () => {
    const Strict = mongoose.model(
      "Strict",
      new Schema({ value: { type: String, validate: () => false } }),
    );
    await Strict.createCollection();
    await expect(
      seedDatabase(mongoose, {
        includeModels: ["Author", "Strict"],
        docsPerModel: 2,
        useTransactions: true,
        logger: collectingLogger(),
      }),
    ).rejects.toThrow(/Seeding failed/);
    expect(await Author.countDocuments()).toBe(0);
    mongoose.deleteModel("Strict");
  });

  it("does not re-insert documents written before a batch failure", async () => {
    const single: Record<string, any>[] = [];
    const adapter: SeedAdapter = {
      listModels: () => ["Author"],
      getModel: (name) => ({
        name,
        estimatedCount: async () => 0,
        randomId: async () => null,
        insertMany: async () => {
          throw new PartialInsertError("duplicate key", 2);
        },
        insertOne: async (doc) => {
          single.push(doc);
          return single.length;
        },
        drop: async () => {},
      }),
    };
    const summary = await seedDatabase(mongoose, {
      adapter,
      includeModels: ["Author"],
      docsPerModel: 5,
      logger: collectingLogger(),
    });
    expect(single).toHaveLength(3);
    expect(summary.inserted).toEqual({ Author: 5 });
  });

  it("maps Mongoose model names onto Prisma delegates and omits __v", async () => {
    const rows: Record<string, any>[] = [];
    const prisma = {
      $transaction: async (fn: any) => fn(prisma),
      author: {
        count: async () => 0,
        deleteMany: async () => {},
        createMany: async ({ data }: any) => {
          rows.push(...data);
          return { count: data.length };
        },
      },
    };
    const adapter = createPrismaAdapter(prisma, { models: [{ name: "author" }] });
    const summary = await seedDatabase(mongoose, {
      adapter,
      includeModels: ["Author"],
      docsPerModel: 2,
      logger: collectingLogger(),
    });
    expect(summary.inserted).toEqual({ Author: 2 });
    expect(rows).toHaveLength(2);
    rows.forEach((row) => expect(Object.keys(row).sort()).toEqual(["email", "name"]));
  });

  it("avoids unique collisions inside a transaction, where a retry is impossible", async () => {
    const Seat = mongoose.model(
      "Seat",
      new Schema({ row: Number, code: { type: String, lowercase: true } })
        .index({ row: 1, code: 1 }, { unique: true }),
    );
    await Seat.init();
    try {
      await Author.create({ email: "taken@example.com" });
      const emails = ["taken@example.com", "a@example.com", "a@example.com", "b@example.com"];
      const codes = ["X", "x", "y"];
      const summary = await seedDatabase(mongoose, {
        includeModels: ["Author", "Seat"],
        docsPerModel: 2,
        useTransactions: true,
        overrides: {
          Author: { email: () => emails.shift() },
          Seat: { row: 1, code: () => codes.shift() },
        },
        logger: collectingLogger(),
      });
      expect(summary.inserted).toEqual({ Author: 2, Seat: 2 });
      expect((await Author.find().lean()).map((a) => a.email).sort()).toEqual([
        "a@example.com",
        "b@example.com",
        "taken@example.com",
      ]);
      expect((await Seat.find().lean()).map((d: any) => d.code).sort()).toEqual(["x", "y"]);
    } finally {
      await Seat.collection.drop();
      mongoose.deleteModel("Seat");
    }
  });

  it("rolls back when a unique value never succeeds in a transaction", async () => {
    await expect(
      seedDatabase(mongoose, {
        includeModels: ["Author"],
        docsPerModel: 2,
        useTransactions: true,
        overrides: { Author: { email: "same@example.com" } },
        logger: collectingLogger(),
      }),
    ).rejects.toThrow(/duplicate key/);
    expect(await Author.countDocuments()).toBe(0);
  });

  // An in-memory stand-in for a Prisma client whose transactions roll back
  function fakePrisma(options: { failBook?: number } = {}) {
    let state: Record<string, any[]> = { author: [], book: [] };
    let bookCreates = 0;
    const clientFor = (get: () => Record<string, any[]>): any => {
      const delegate = (name: string) => ({
        count: async () => get()[name].length,
        findFirst: async ({ skip }: any) => get()[name][skip],
        deleteMany: async () => void (get()[name] = []),
        createMany: async () => {
          throw new Error("Unknown argument `skipDuplicates`");
        },
        create: async ({ data }: any) => {
          if (name === "book" && ++bookCreates === options.failBook) {
            throw new Error("book rejected");
          }
          // Ids start at 0 on purpose
          const row = { ...data, id: get()[name].length };
          get()[name].push(row);
          return row;
        },
      });
      return { author: delegate("author"), book: delegate("book") };
    };
    const prisma = {
      ...clientFor(() => state),
      $transaction: async (fn: any) => {
        const draft = structuredClone(state);
        const result = await fn(clientFor(() => draft));
        state = draft;
        return result;
      },
    };
    return { prisma, rows: () => state };
  }
  const prismaModels = { models: [{ name: "author" }, { name: "book" }] };

  it.each([false, true])(
    "links refs to rows in the adapter's database (transactions: %s)",
    async (useTransactions) => {
      await Author.create({ email: "mongo@example.com" });
      const { prisma, rows } = fakePrisma();
      await seedDatabase(mongoose, {
        adapter: createPrismaAdapter(prisma, prismaModels),
        includeModels: ["Author", "Book"],
        docsPerModel: { Author: 0, Book: 4 },
        useTransactions,
        logger: collectingLogger(),
      });
      // One author was created for the refs, in the adapter's database only
      expect(rows().author).toHaveLength(1);
      expect(rows().book.map((b) => b.author)).toEqual([0, 0, 0, 0]);
      expect(await Author.countDocuments()).toBe(1);
    },
  );

  it("retries a row the Prisma adapter could not insert instead of dropping it", async () => {
    const { prisma, rows } = fakePrisma({ failBook: 2 });
    const logger = collectingLogger();
    const summary = await seedDatabase(mongoose, {
      adapter: createPrismaAdapter(prisma, prismaModels),
      includeModels: ["Author", "Book"],
      docsPerModel: 3,
      logger,
    });
    expect(summary.inserted).toEqual({ Author: 3, Book: 3 });
    expect(rows().book).toHaveLength(3);
    expect(logger.warnings.join()).toMatch(/book rejected/);
  });

  it("rolls back a Prisma adapter transaction when seeding fails", async () => {
    const { prisma, rows } = fakePrisma();
    await expect(
      seedDatabase(mongoose, {
        adapter: createPrismaAdapter(prisma, prismaModels),
        includeModels: ["Author", "Book"],
        docsPerModel: 2,
        useTransactions: true,
        overrides: {
          Book: {
            title: () => {
              throw new Error("boom");
            },
          },
        },
        logger: collectingLogger(),
      }),
    ).rejects.toThrow(/boom/);
    expect(rows()).toEqual({ author: [], book: [] });
  });
});

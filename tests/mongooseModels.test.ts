import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { createFactory, seedDatabase } from "../src";

jest.setTimeout(120000);

const { Schema } = mongoose;
const warnings: string[] = [];
const logger = {
  info() {},
  warn: (...args: any[]) => void warnings.push(args.join(" ")),
  error() {},
  debug() {},
};

describe("indexes, ids, discriminators and refs", () => {
  let replSet: MongoMemoryReplSet;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(replSet.getUri("models_db"));
  });

  beforeEach(() => void (warnings.length = 0));

  afterEach(async () => {
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
    mongoose.deleteModel(/.*/);
    await mongoose.connection.dropDatabase();
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });

  it("keeps the indexes of a collection it empties", async () => {
    const Item = mongoose.model("Item", new Schema({ code: { type: String, unique: true } }));
    const options = { docsPerModel: 3, dropBeforeSeed: true, logger };
    await seedDatabase(mongoose, options);
    await seedDatabase(mongoose, options);
    expect(await Item.countDocuments()).toBe(3);
    expect((await Item.collection.indexes()).map((i) => i.name)).toContain("code_1");
  });

  it("puts emptied collections back when a transaction fails", async () => {
    const Item = mongoose.model("Item", new Schema({ code: String }));
    await Item.create({ code: "kept" });
    await expect(
      seedDatabase(mongoose, {
        docsPerModel: 1,
        dropBeforeSeed: true,
        useTransactions: true,
        overrides: { Item: { code: () => { throw new Error("boom"); } } },
        logger,
      }),
    ).rejects.toThrow(/boom/);
    expect((await Item.find().lean()).map((d) => d.code)).toEqual(["kept"]);
  });

  it("commits a transaction right after the models of a new database are defined", async () => {
    const models = ["A", "B", "C", "D"].map((name) =>
      mongoose.model(name, new Schema({ code: { type: String, unique: true }, other: { type: Number, index: true } })),
    );
    await seedDatabase(mongoose, { docsPerModel: 5, useTransactions: true, logger });
    for (const model of models) expect(await model.countDocuments()).toBe(5);
  });

  it("reports why a commit failed, not that the abort after it failed", async () => {
    mongoose.model("Item", new Schema({ code: String }));
    const { createMongooseAdapter } = await import("../src");
    const adapter = createMongooseAdapter(mongoose);
    const start = adapter.startSession!.bind(adapter);
    adapter.startSession = async () => {
      const session = await start();
      const commit = session.commit.bind(session);
      session.commit = async () => {
        await commit();
        throw new Error("commit was lost");
      };
      return session;
    };
    await expect(
      seedDatabase(mongoose, { adapter, docsPerModel: 1, useTransactions: true, logger }),
    ).rejects.toThrow(/commit was lost/);
  });

  it.each([false, true])(
    "resolves collisions on a compound unique index (transactions: %s)",
    async (useTransactions) => {
      const ref = (name: string) => ({ type: Schema.Types.ObjectId, ref: name, required: true });
      mongoose.model("User", new Schema({ name: String }));
      mongoose.model("Product", new Schema({ title: String }));
      const Review = mongoose.model(
        "Review",
        new Schema({ rating: Number, user: ref("User"), product: ref("Product") })
          .index({ user: 1, product: 1 }, { unique: true }),
      );
      // 20 of 100 possible pairs: some collide on the way
      await seedDatabase(mongoose, {
        docsPerModel: { User: 10, Product: 10, Review: 20 },
        useTransactions,
        seed: 1,
        logger,
      });
      const pairs = (await Review.find().lean()).map((r) => `${r.user}:${r.product}`);
      expect(new Set(pairs).size).toBe(20);
    },
  );

  it("generates ids Mongoose does not create, and refs that follow their type", async () => {
    const Team = mongoose.model("Team", new Schema({ _id: String, name: String }));
    const Room = mongoose.model("Room", new Schema({ _id: Number }));
    mongoose.model("Token", new Schema({ _id: Schema.Types.UUID }));
    mongoose.model("Manual", new Schema({ _id: Schema.Types.ObjectId }));
    mongoose.model("Fixed", new Schema({ _id: { type: String, default: () => `id-${Math.random()}` } }));
    const Member = mongoose.model(
      "Member",
      new Schema({
        team: { type: String, ref: "Team", required: true },
        rooms: [{ type: Number, ref: "Room" }],
        elsewhere: { type: String, ref: "Missing" },
      }),
    );
    const summary = await seedDatabase(mongoose, { docsPerModel: 5, logger });
    expect(Object.values(summary.inserted)).toEqual([5, 5, 5, 5, 5, 5]);

    const teams = (await Team.find().lean()).map((t) => t._id);
    const rooms = (await Room.find().lean()).map((r) => r._id);
    for (const member of await Member.find().lean()) {
      expect(teams).toContain(member.team);
      member.rooms.forEach((room) => expect(rooms).toContain(room));
      expect(member.elsewhere).toBeUndefined();
    }
    expect((await mongoose.models.Fixed.findOne().lean() as any)._id).toMatch(/^id-/);

    const created = await createFactory(mongoose, { logger }).create("Member");
    expect(teams).toContain(created.team);
  });

  it("seeds discriminators as their own type, and empties only their own documents", async () => {
    const Animal = mongoose.model("Animal", new Schema({ name: String }, { discriminatorKey: "kind" }));
    const Dog = Animal.discriminator("Dog", new Schema({ barks: { type: Number, required: true } }));
    const Owner = mongoose.model(
      "Owner",
      new Schema({ dog: { type: Schema.Types.ObjectId, ref: "Dog", required: true } }),
    );
    await seedDatabase(mongoose, { docsPerModel: { Animal: 30, Dog: 1, Owner: 5 }, logger });
    expect(await Animal.countDocuments({ kind: { $exists: false } })).toBe(30);
    // Refs reach the one dog among the other animals, without creating more
    const dog = await Dog.findOne().lean();
    expect(await Dog.countDocuments()).toBe(1);
    (await Owner.find().lean()).forEach((o) => expect(String(o.dog)).toBe(String(dog!._id)));

    await seedDatabase(mongoose, { includeModels: ["Dog"], docsPerModel: 2, dropBeforeSeed: true, logger });
    expect(await Dog.countDocuments()).toBe(2);
    expect(await Animal.countDocuments()).toBe(32);
  });
});

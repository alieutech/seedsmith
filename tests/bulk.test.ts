import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { seedDatabase, type SeedOptions } from "../src";
import { canInsertInBulk } from "../src/mongoose/bulk";

jest.setTimeout(120000);

const { Schema } = mongoose;
const warnings: string[] = [];
const logger = {
  info() {},
  warn: (...args: any[]) => void warnings.push(args.join(" ")),
  error() {},
  debug() {},
};

describe("bulk inserts", () => {
  let replSet: MongoMemoryReplSet;
  let operations: string[] = [];

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(replSet.getUri("bulk_db"));
    mongoose.set("debug", (_collection: string, method: string) => void operations.push(method));
  });
  beforeEach(() => {
    operations = [];
    warnings.length = 0;
  });
  afterEach(async () => {
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
    mongoose.deleteModel(/.*/);
    await mongoose.connection.dropDatabase();
  });
  afterAll(async () => {
    mongoose.set("debug", false);
    await mongoose.disconnect();
    await replSet.stop();
  });

  const seed = (options: SeedOptions) => seedDatabase(mongoose, { logger, ...options });
  const writes = () => operations.filter((o) => /^insert/.test(o)).length;

  it("writes many documents with few operations", async () => {
    const User = mongoose.model("User", new Schema({ name: String }, { timestamps: true }));
    const Post = mongoose.model(
      "Post",
      new Schema({ author: { type: Schema.Types.ObjectId, ref: "User", required: true }, views: { type: Number, default: 7 } }),
    );
    const { inserted } = await seed({ docsPerModel: 1200 });
    expect(inserted).toEqual({ User: 1200, Post: 1200 });
    expect(operations.filter((o) => o !== "createIndex" && o !== "createCollection").length).toBeLessThan(20);
    expect(await User.countDocuments({ createdAt: { $type: "date" } })).toBe(1200);
    expect(await Post.countDocuments({ views: 7 })).toBe(1200);
    const authors = await Post.distinct("author");
    expect(authors.length).toBeGreaterThan(500);
    expect(await User.countDocuments({ _id: { $in: authors } })).toBe(authors.length);
  });

  it("goes on in bulk after a collision", async () => {
    const Code = mongoose.model("Code", new Schema({ code: { type: String, unique: true } }));
    const used = new Set<number>();
    const { inserted } = await seed({
      docsPerModel: 1100,
      overrides: {
        Code: {
          // Two documents repeat an earlier value, the first time round
          code: (_faker, { index }) => {
            if ([3, 900].includes(index) && !used.has(index)) {
              used.add(index);
              return "c1";
            }
            return `c${index}`;
          },
        },
      },
    });
    expect(inserted.Code).toBe(1100);
    expect((await Code.distinct("code")).length).toBe(1100);
    expect(writes()).toBeLessThan(12);
    expect(warnings).toEqual([]);
  });

  it("still runs the save hooks of a model, in order", async () => {
    const saved: number[] = [];
    const schema = new Schema({ password: String, number: Number });
    schema.pre("save", async function () {
      this.password = "hashed";
      this.number = (await mongoose.model("Account").countDocuments()) + 1;
      saved.push(this.number);
    });
    const Account = mongoose.model("Account", schema);
    await seed({ docsPerModel: 20 });
    expect(await Account.countDocuments({ password: "hashed" })).toBe(20);
    expect(saved).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("recognises models that need to be saved one by one", () => {
    const check = (schema: mongoose.Schema) => {
      const model = mongoose.model("Check", schema, undefined, { overwriteModels: true } as any);
      mongoose.deleteModel("Check");
      return canInsertInBulk(model);
    };
    const withHook = (add: (s: any) => void) => {
      const schema = new Schema({ a: String });
      add(schema);
      return schema;
    };
    expect(check(new Schema({ a: String, list: [new Schema({ b: String })] }, { timestamps: true }))).toBe(true);
    expect(check(withHook((s) => s.pre("find", () => {})))).toBe(true);
    expect(check(withHook((s) => s.pre("save", () => {})))).toBe(false);
    expect(check(withHook((s) => s.post("save", () => {})))).toBe(false);
    expect(check(withHook((s) => s.pre("validate", () => {})))).toBe(false);
    expect(check(withHook((s) => s.pre("insertMany", () => {})))).toBe(false);
    expect(check(new Schema({ list: [withHook((s) => s.pre("save", () => {}))] }))).toBe(false);
    expect(check(new Schema({ a: String }, { validateBeforeSave: false }))).toBe(false);
  });

  it("counts documents created only because another one needed them", async () => {
    const ref = (name: string) => ({ type: Schema.Types.ObjectId, ref: name });
    const A = mongoose.model("A", new Schema({ b: { ...ref("B"), required: true } }));
    const B = mongoose.model("B", new Schema({ a: ref("A"), c: ref("C") }));
    const C = mongoose.model("C", new Schema({ b: ref("B") }));
    const { inserted } = await seed({ docsPerModel: 3 });
    const stored = { A: await A.countDocuments(), B: await B.countDocuments(), C: await C.countDocuments() };
    expect(inserted).toEqual(stored);
    expect(Object.values(stored).some((n) => n > 3)).toBe(true);
  });

  it.each([["Post", "User"], ["User", "Post"]])(
    "seeds models that refer to each other when only one side is required (%s first)",
    async (...order) => {
      const id = Schema.Types.ObjectId;
      const schemas: Record<string, mongoose.Schema> = {
        Post: new Schema({ title: String, author: { type: id, ref: "User", required: true } }),
        User: new Schema({ name: String, favorite: { type: id, ref: "Post" } }),
      };
      order.forEach((name) => mongoose.model(name, schemas[name]));
      await seed({ docsPerModel: 5 });
      const users = await mongoose.model("User").distinct("_id");
      const posts = await mongoose.model("Post").find().lean<any[]>();
      expect(posts).toHaveLength(5);
      posts.forEach((p) => expect(users.map(String)).toContain(String(p.author)));
      const favorites = await mongoose.model("User").distinct("favorite");
      favorites.filter(Boolean).forEach((f) => expect(posts.map((p) => String(p._id))).toContain(String(f)));
    },
  );
});

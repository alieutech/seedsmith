import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { parsePrismaSchema, seedDatabase, seedPrisma, type SeedOptions } from "../src";

jest.setTimeout(120000);

const { Schema } = mongoose;
const ref = (name: string, required = true) => ({ type: Schema.Types.ObjectId, ref: name, required });

const warnings: string[] = [];
const logger = {
  info() {},
  warn: (...args: any[]) => void warnings.push(args.join(" ")),
  error() {},
  debug() {},
};
beforeEach(() => void (warnings.length = 0));

const countBy = (docs: any[], path: string) => {
  const counts: Record<string, number> = {};
  for (const doc of docs) counts[String(doc[path])] = (counts[String(doc[path])] ?? 0) + 1;
  return counts;
};

describe("relations with Mongoose", () => {
  let replSet: MongoMemoryReplSet;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(replSet.getUri("relations_db"));
  });
  afterEach(async () => {
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
    mongoose.deleteModel(/.*/);
    await mongoose.connection.dropDatabase();
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });

  // A blog where User and Post refer to each other
  function blog() {
    const userSchema = new Schema({
      email: { type: String, unique: true },
      posts: [ref("Post", false)],
      favorite: ref("Post", false),
    });
    userSchema.virtual("comments", { ref: "Comment", localField: "_id", foreignField: "by" });
    return {
      User: mongoose.model("User", userSchema),
      Post: mongoose.model("Post", new Schema({ title: String, author: ref("User") })),
      Comment: mongoose.model(
        "Comment",
        new Schema({ text: String, post: ref("Post"), by: ref("User"), parent: ref("Comment", false) }),
      ),
    };
  }

  const seed = (options: SeedOptions) => seedDatabase(mongoose, { logger, ...options });

  it.each([false, true])(
    "gives each parent its share, down a chain (transactions: %s)",
    async (useTransactions) => {
      const { User, Post, Comment } = blog();
      const summary = await seed({
        docsPerModel: { User: 6 },
        relations: { User: { Post: { min: 2, max: 4 } }, Post: { Comment: 3 } },
        useTransactions,
      });
      const users = await User.find().lean();
      const posts = await Post.find().lean();
      const comments = await Comment.find().lean();
      expect(summary.inserted).toEqual({ User: 6, Post: posts.length, Comment: comments.length });

      const perUser = countBy(posts, "author");
      expect(Object.keys(perUser).sort()).toEqual(users.map((u) => String(u._id)).sort());
      expect(Math.min(...Object.values(perUser))).toBeGreaterThanOrEqual(2);
      expect(Math.max(...Object.values(perUser))).toBeLessThanOrEqual(4);
      expect(Object.values(countBy(comments, "post"))).toEqual(posts.map(() => 3));

      // The array on the user mirrors the posts that name the user as author
      for (const user of users) {
        const own = posts.filter((p) => String(p.author) === String(user._id));
        expect(user.posts.map(String).sort()).toEqual(own.map((p) => String(p._id)).sort());
      }
      const commentIds = comments.map((c) => String(c._id));
      const replies = comments.filter((c) => c.parent);
      expect(replies.length).toBeGreaterThan(0);
      replies.forEach((c) => expect(commentIds).toContain(String(c.parent)));
      expect(warnings).toEqual([]);
    },
  );

  it("shows the same structure in a dry run, and writes nothing", async () => {
    const { User } = blog();
    const { samples, generated } = await seed({
      dryRun: true,
      docsPerModel: { User: 4 },
      relations: { User: { posts: 2, comments: 1 } },
    });
    expect(generated).toEqual({ User: 4, Post: 8, Comment: 4 });
    expect(samples!.User.every((u) => u.posts.length === 2)).toBe(true);
    expect(Object.values(countBy(samples!.Comment, "by"))).toEqual([1, 1, 1, 1]);
    expect(await User.countDocuments()).toBe(0);
  });

  it("links arrays of refs to different documents", async () => {
    mongoose.model("Tag", new Schema({ name: String }));
    const Person = mongoose.model(
      "Person",
      new Schema({ tags: [ref("Tag", false)], friends: [ref("Person", false)] }),
    );
    await seed({
      docsPerModel: 6,
      relations: { Person: { tags: { min: 4, max: 6 }, friends: 5 } },
    });
    for (const person of await Person.find().lean()) {
      const tags = person.tags.map(String);
      expect(tags.length).toBeGreaterThanOrEqual(4);
      expect(new Set(tags).size).toBe(tags.length);
      const friends = person.friends.map(String);
      expect(new Set(friends).size).toBe(5);
      expect(friends).not.toContain(String(person._id));
    }
    expect(warnings).toEqual([]);

    await seed({ dryRun: true, docsPerModel: 2, relations: { Person: { tags: 3 } } });
    expect(warnings.join()).toMatch(/'Person.tags' should link to at least 3 'Tag'.*only 2/);
  });

  it.each([false, true])(
    "finds the pairs that are left when most are taken (transactions: %s)",
    async (useTransactions) => {
      mongoose.model("User", new Schema({ name: String }));
      mongoose.model("Post", new Schema({ title: String }));
      const Like = mongoose.model(
        "Like",
        new Schema({ user: ref("User"), post: ref("Post") }).index({ user: 1, post: 1 }, { unique: true }),
      );
      await seed({ docsPerModel: 5, relations: { User: { Like: 4 } }, useTransactions, seed: 2 });
      const likes = await Like.find().lean();
      expect(Object.values(countBy(likes, "user"))).toEqual([4, 4, 4, 4, 4]);
      expect(new Set(likes.map((l) => `${l.user}:${l.post}`)).size).toBe(20);
    },
  );

  it("seeds a model that refers to itself and requires another, without extras", async () => {
    const { Comment } = blog();
    const summary = await seed({ docsPerModel: 5, excludeModels: [] });
    expect(summary.inserted.Comment).toBe(5);
    expect(await Comment.countDocuments()).toBe(5);
  });

  it("explains relations it cannot apply", async () => {
    blog();
    mongoose.model("Edit", new Schema({ author: ref("User"), editor: ref("User") }));
    mongoose.model("Badge", new Schema({ user: { ...ref("User"), unique: true } }));
    const attempt = (relations: any, extra: SeedOptions = {}) =>
      expect(seed({ dryRun: true, docsPerModel: 1, relations, ...extra })).rejects;

    await attempt({ User: { Post: { min: 3, max: 1 } } }).toThrow(/`relations.User.Post` must be a whole number/);
    await attempt({ User: { Post: -1 } }).toThrow(/whole number/);
    await attempt({ User: { Post: { mni: 1 } } }).toThrow(/whole number/);
    await attempt({ User: { Pots: 1 } }).toThrow(/does not name a related model/);
    await attempt({ Post: { Edit: 1 } }).toThrow(/'Edit' has no field that refers to 'Post'/);
    await attempt({ User: { Edit: 1 } }).toThrow(/ambiguous. Use one of: 'Edit.author', 'Edit.editor'/);
    await attempt({ User: { "Edit.nope": 1 } }).toThrow(/'Edit.nope' does not refer to 'User'/);
    await attempt({ User: { Badge: 2 } }).toThrow(/cannot be above 1, because 'Badge.user' is unique/);
    await attempt({ User: { Comment: 1 }, Post: { Comment: 1 } }).toThrow(/both decide how many/);
    await attempt({ Comment: { Comment: 1 } }).toThrow(/without end/);
    await attempt({ User: { Post: 1 } }, { overrides: { Post: { author: null } } }).toThrow(
      /both `relations` and `overrides`/,
    );
    await seed({ dryRun: true, docsPerModel: { Post: 9 }, relations: { User: { Post: 1, "Edit.editor": 1 } } });
    expect(warnings).toEqual([expect.stringMatching(/docsPerModel for 'Post' ignored/)]);
  });
});

describe("relations with Prisma", () => {
  const datamodel = parsePrismaSchema(`
    model User {
      id Int @id @default(autoincrement())
      written Post[] @relation("author")
      edited Post[] @relation(name: "editor")
      friends User[] @relation("friends")
      friendOf User[] @relation("friends")
    }
    model Post {
      id Int @id @default(autoincrement())
      authorId Int
      author User @relation("author", fields: [authorId], references: [id])
      editorId Int?
      editor User? @relation(fields: [editorId], references: [id], name: "editor")
      tags Tag[]
    }
    model Tag {
      id Int @id @default(autoincrement())
      posts Post[]
    }
  `);
  const delegate = { findMany: async () => [] };
  const client = { $transaction: async (fn: any) => fn({}), user: delegate, post: delegate, tag: delegate };
  const preview = (options: any) =>
    seedPrisma(client, { datamodel, dryRun: true, docsPerModel: 5, logger, ...options });

  it("tells apart relations between the same two models", async () => {
    for (const key of ["edited", "Post.editor", "Post.editorId"]) {
      const { samples } = await preview({ relations: { User: { [key]: 2 } } });
      expect(samples!.Post).toHaveLength(10);
      expect(Object.values(countBy(samples!.Post, "editorId"))).toEqual([2, 2, 2, 2, 2]);
    }
  });

  it("links many-to-many relations from either side, and by default", async () => {
    const linksOf = (rows: any[], list: string) => rows.map((r) => new Set(r[list].map((l: any) => l.id)).size);
    const byDefault = (await preview({})).samples!;
    linksOf(byDefault.Post, "tags").forEach((n) => expect([1, 2, 3]).toContain(n));
    expect(byDefault.User[0].friends).toBeUndefined();

    expect(linksOf((await preview({ relations: { Post: { tags: 4 } } })).samples!.Post, "tags")).toEqual([4, 4, 4, 4, 4]);
    const fromTag = (await preview({ relations: { Tag: { Post: 2 } } })).samples!;
    expect(linksOf(fromTag.Tag, "posts")).toEqual([2, 2, 2, 2, 2]);
    expect(fromTag.Post[0].tags).toBeUndefined();

    const { User } = (await preview({ relations: { User: { friends: 4 } } })).samples!;
    User.forEach((u) => expect(u.friends.map((f: any) => f.id)).not.toContain(u.id));
    expect(linksOf(User, "friends")).toEqual([4, 4, 4, 4, 4]);
  });

  it("explains relations it cannot apply", async () => {
    await expect(preview({ relations: { User: { Post: 1 } } })).rejects.toThrow(
      /ambiguous. Use one of: 'Post.author', 'Post.editor'/,
    );
    await expect(preview({ relations: { Tag: { User: 1 } } })).rejects.toThrow(/no matching relation/);
    await expect(preview({ relations: { User: { nope: 1 } } })).rejects.toThrow(/does not name/);
    await expect(preview({ relations: { Tag: { posts: 1 }, Post: { tags: 1 } } })).rejects.toThrow(/two sides/);
    await preview({ includeModels: ["Post", "User"], relations: { Tag: { posts: 1 }, Post: { tags: 1 } } });
    expect(warnings).toEqual([
      expect.stringMatching(/Relations for 'Tag' ignored/),
      expect.stringMatching(/`relations.Post.tags` ignored/),
    ]);
  });
});

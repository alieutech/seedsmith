import fs from "fs";
import os from "os";
import path from "path";
import { execFile } from "child_process";

jest.setTimeout(120000);

const repoRoot = path.resolve(__dirname, "..");
const bin = (name: string) => path.join(repoRoot, "node_modules", name);

const schema = `
generator client {
  provider = "prisma-client-js"
  output   = "../generated"
}
datasource db {
  provider = "sqlite"
}
enum Role {
  USER
  ADMIN
}
model User {
  id        Int      @id @default(autoincrement())
  email     String   @unique
  role      Role
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  managerId Int?
  manager   User?    @relation("team", fields: [managerId], references: [id])
  reports   User[]   @relation("team")
  profile   Profile?
  posts     Post[]
  likes     Like[]
}
model Profile {
  id     String @id @default(uuid())
  bio    String
  userId Int    @unique
  user   User   @relation(fields: [userId], references: [id])
}
model Post {
  id       Int    @id @default(autoincrement())
  title    String
  views    BigInt
  meta     Json
  authorId Int
  author   User   @relation(fields: [authorId], references: [id])
  likes    Like[]
  tags     Tag[]
}
model Tag {
  id    Int    @id @default(autoincrement())
  name  String @unique
  posts Post[]
}
model Like {
  userId Int
  postId Int
  user   User @relation(fields: [userId], references: [id])
  post   Post @relation(fields: [postId], references: [id])
  @@id([userId, postId])
}
`;

const tables = `
CREATE TABLE User (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, role TEXT NOT NULL,
  createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, updatedAt DATETIME NOT NULL,
  managerId INTEGER REFERENCES User (id) ON DELETE SET NULL);
CREATE TABLE Profile (id TEXT PRIMARY KEY, bio TEXT NOT NULL, userId INTEGER NOT NULL UNIQUE REFERENCES User (id));
CREATE TABLE Post (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, views BIGINT NOT NULL,
  meta JSONB NOT NULL, authorId INTEGER NOT NULL REFERENCES User (id));
CREATE TABLE "Like" (userId INTEGER NOT NULL REFERENCES User (id), postId INTEGER NOT NULL REFERENCES Post (id),
  PRIMARY KEY (userId, postId));
CREATE TABLE Tag (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
CREATE TABLE "_PostToTag" (A INTEGER NOT NULL REFERENCES Post (id) ON DELETE CASCADE,
  B INTEGER NOT NULL REFERENCES Tag (id) ON DELETE CASCADE, UNIQUE (A, B));
`;

// Prints the row counts and the number of broken foreign keys as JSON
const report = `
const db = require("better-sqlite3")("dev.db");
const spread = (sql) => {
  const all = db.prepare(sql).all().map((r) => r.n);
  return [all.length, Math.min(...all), Math.max(...all)];
};
const count = (t) => db.prepare('select count(*) as n from "' + t + '"').get().n;
console.log(JSON.stringify({
  counts: ["User", "Profile", "Post", "Like"].map(count),
  broken: db.pragma("foreign_key_check").length,
  // How many parents, and the fewest and most children any of them has
  postsPerUser: spread('select (select count(*) from Post p where p.authorId = u.id) as n from User u'),
  likesPerPost: spread('select (select count(*) from "Like" l where l.postId = p.id) as n from Post p'),
  tagsPerPost: spread('select (select count(*) from "_PostToTag" t where t.A = p.id) as n from Post p'),
}));
`;

const library = `
const { seedPrisma, createPrismaFactory } = require(${JSON.stringify(path.join(repoRoot, "src/index.ts"))});
const { Prisma } = require("./generated");
const { prisma } = require("./db");
const logger = { info() {}, warn() {}, error() {}, debug() {} };
(async () => {
  const out = {};
  // The datamodel exactly as the README shows it
  const datamodel = Prisma.dmmf.datamodel;
  out.seeded = (await seedPrisma(prisma, { datamodel, docsPerModel: 4, useTransactions: true, logger })).inserted;
  await seedPrisma(prisma, {
    docsPerModel: 2, useTransactions: true, logger,
    overrides: { Post: { title: () => { throw new Error("boom"); } } },
  }).catch((e) => { out.error = e.message; });
  out.usersAfterRollback = await prisma.user.count();
  const factory = createPrismaFactory(prisma, { datamodel, logger });
  const admin = await factory.create("User", { role: "ADMIN" });
  const post = await factory.create("Post", { authorId: admin.id });
  out.factory = [admin.role, post.authorId === admin.id];

  // Bulk inserts, also when some rows collide, and one by one for an extended client
  const { count } = await seedPrisma(prisma, {
    datamodel, includeModels: ["Tag"], docsPerModel: 700, logger, seed: 3,
    overrides: { Tag: { name: (f, { index }) => index === 650 && !out.retried ? ((out.retried = true), "bulk#0") : "bulk#" + index } },
  }).then(async () => ({ count: await prisma.tag.findMany({ where: { name: { startsWith: "bulk#" } } }) }));
  out.bulk = [count.length, new Set(count.map((t) => t.name)).size];
  let creates = 0;
  const extended = prisma.$extends({ query: { tag: { create({ args, query }) {
    creates++;
    args.data.name = "hook#" + creates;
    return query(args);
  } } } });
  await seedPrisma(extended, { datamodel, includeModels: ["Tag"], docsPerModel: 5, logger });
  out.extension = [creates, await prisma.tag.count({ where: { name: { startsWith: "hook#" } } })];
  await prisma.$disconnect();
  console.log(JSON.stringify(out));
})().catch((e) => { console.error(e); process.exit(1); });
`;

// Runs against a generated Prisma client and a SQLite file, in a separate process
describe("a real Prisma client", () => {
  let dir: string;

  function run(...args: string[]) {
    const env = { ...process.env, NODE_ENV: "test", DATABASE_URL: "file:./dev.db" };
    return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, args, { cwd: dir, env, timeout: 60000 }, (err, stdout, stderr) =>
        resolve({ code: err ? 1 : 0, stdout, stderr }),
      );
    });
  }
  const cli = (...args: string[]) =>
    run(bin("tsx/dist/cli.mjs"), path.join(repoRoot, "src/cli.ts"), ...args);
  const contents = async () => JSON.parse((await run("report.js")).stdout);

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "seedsmith-prisma-"));
    fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
    fs.mkdirSync(path.join(dir, "prisma"));
    const files: Record<string, string> = {
      "package.json": "{}",
      "prisma/schema.prisma": schema,
      "db.js":
        'const { PrismaClient } = require("./generated");\n' +
        'const { PrismaBetterSqlite3 } = require("@prisma/adapter-better-sqlite3");\n' +
        "exports.prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: process.env.DATABASE_URL }) });\n",
      "seed.config.js": 'module.exports = { prismaClient: () => require("./db").prisma };\n',
      "report.js": report,
      "library.js": library,
      "create.js":
        'const fs = require("fs");\nfs.rmSync("dev.db", { force: true });\n' +
        `require("better-sqlite3")("dev.db").exec(${JSON.stringify(tables)});\n`,
    };
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), content);
    }
    const generated = await run(bin("prisma/build/index.js"), "generate");
    if (generated.code) throw new Error(generated.stderr);
  });

  beforeEach(async () => {
    const created = await run("create.js");
    if (created.code) throw new Error(created.stderr);
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("is seeded by the CLI, and emptied first with --drop", async () => {
    const first = await cli("--count", "5");
    expect(first.stderr).toBe("");
    expect(first.code).toBe(0);
    expect(await contents()).toMatchObject({ counts: [5, 5, 5, 5], broken: 0 });

    expect((await cli("--drop", "--count=2")).code).toBe(0);
    expect(await contents()).toMatchObject({ counts: [2, 2, 2, 2], broken: 0 });
  });

  it("shows what would really be inserted in a dry run", async () => {
    const result = await cli("--dry-run", "-c", "1");
    expect(result.stdout).toMatch(/role: '(USER|ADMIN)'/);
    expect(result.stdout).not.toMatch(/createdAt/);
    expect((await contents()).counts).toEqual([0, 0, 0, 0]);
  });

  it.each([[], ["--transactions"]])("follows the relations in the config file %s", async (...flags) => {
    fs.writeFileSync(
      path.join(dir, "seed.config.js"),
      `module.exports = {
        prismaClient: () => require("./db").prisma,
        docsPerModel: { User: 6, Tag: 8 },
        relations: {
          User: { posts: { min: 2, max: 4 }, profile: 1 },
          Post: { Like: { min: 5, max: 6 }, tags: { min: 3, max: 5 } },
        },
      };`,
    );
    const result = await cli(...flags);
    expect(result.stderr).toBe("");
    const found = await contents();
    expect(found.broken).toBe(0);
    expect(found.counts.slice(0, 2)).toEqual([6, 6]);
    const [users, fewest, most] = found.postsPerUser;
    expect(users).toBe(6);
    expect(fewest).toBeGreaterThanOrEqual(2);
    expect(most).toBeLessThanOrEqual(4);
    // Up to every user likes a post, so the last ones are hard to find
    expect(found.likesPerPost[1]).toBeGreaterThanOrEqual(5);
    expect(found.likesPerPost[2]).toBeLessThanOrEqual(6);
    expect(found.tagsPerPost[1]).toBeGreaterThanOrEqual(3);
    expect(found.tagsPerPost[2]).toBeLessThanOrEqual(5);
  });

  it("works with seedPrisma, transactions and factories", async () => {
    const result = await run(bin("tsx/dist/cli.mjs"), "library.js");
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual({
      seeded: { User: 4, Profile: 4, Post: 4, Tag: 4, Like: 4 },
      error: expect.stringMatching(/boom/),
      usersAfterRollback: 4,
      factory: ["ADMIN", true],
      retried: true,
      bulk: [700, 700],
      extension: [5, 5],
    });
    expect((await contents()).broken).toBe(0);
  });
});

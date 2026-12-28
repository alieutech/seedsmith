# SeedSmith

[![CI](https://github.com/alieutech/seedsmith/actions/workflows/ci.yml/badge.svg)](https://github.com/alieutech/seedsmith/actions/workflows/ci.yml)
[![npm version](https://badge.fury.io/js/@alieutech%2Fseedsmith.svg)](https://www.npmjs.com/package/@alieutech/seedsmith)

A Node.js + TypeScript CLI and library that auto-generates seed data for MongoDB (Mongoose) and Prisma with realistic fake data.

## Features

- 🎭 Uses `@faker-js/faker` to generate realistic values
- 🔍 Inspects Mongoose schemas automatically, including arrays, nested subdocuments and maps
- ✅ Respects `enum`, `min`, `max`, `minlength`, `maxlength` and simple `match` validators
- 🔗 Handles refs and relations by seeding referenced models first and linking to their rows
- 🛡️ Prevents seeding when `NODE_ENV=production`
- 🔌 Pluggable adapter pattern for multiple ORMs
- 📦 Works with Mongoose and with Prisma (reads your Prisma schema directly)
- 🎲 Deterministic seeding via seed option
- 🔄 Transaction support
- 🎯 Realistic values from field names: emails, addresses, companies, prices, birth dates and [many more](#realistic-values)
- ✏️ Per-field overrides: fixed values or your own generator functions
- ⚡ Fast: writes in bulk, and still runs your Mongoose save hooks
- 🌍 Local names and places: `--locale en_GM`, `fr`, `pt_BR` or your own lists
- 🌳 Relationship control: "each user has 3 to 5 posts"
- 👀 Dry run: preview the generated documents without writing anything
- ⚡ Zero-config CLI: detects Prisma or Mongoose, reads `.env`, loads TypeScript models
- 🧪 Factories for tests: create one valid document on demand

## Quick start

```bash
npm install -D @alieutech/seedsmith

npx seedsmith --dry-run   # preview the data, nothing is written
npx seedsmith             # seed the database
```

That is all a typical project needs. SeedSmith works out the rest:

- **Which ORM**: a Prisma schema (`prisma/schema.prisma`) means Prisma; otherwise it looks for a Mongoose models folder in `./models`, `./src/models` and similar places.
- **Which database**: the connection string is read from `.env.local` or `.env`. For MongoDB it looks at `MONGO_URI`, `MONGODB_URI` and `DATABASE_URL`; for Prisma it uses the variable your schema names.
- **TypeScript models**: `.ts` model files are loaded with the `tsx` or `ts-node` already in your project. If you have neither, run `npm install -D tsx`.

`npx seedsmith init` writes a starter `seed.config.js` and adds a `"seed"` script to `package.json`, so the team can run `npm run seed`.

**Safety:** when SeedSmith finds the connection string by itself and it does not point at a local database, it shows the host and asks before writing anything. In scripts and CI, pass `--yes` to confirm. A connection string you pass with `--uri` is taken as intended.

## Install

```bash
# in your project (Mongoose projects need mongoose, which you already have)
npm install -D @alieutech/seedsmith
```

Requires Node.js 20.19 or newer. `mongoose` (v8 or v9) is an optional peer dependency, so SeedSmith uses the copy your models use. Prisma projects do not need it.

## CLI usage

```bash
# Detect everything
seedsmith

# Be explicit
seedsmith --uri mongodb://localhost:27017/mydb --models ./path/to/models --count 25

# Include/Exclude models
seedsmith --include User,Post --exclude Log

# Empty the collections or tables before seeding
seedsmith --drop

# Prisma project that also has a models folder
seedsmith --orm prisma
```

### CLI options

| Flag | Description |
| --- | --- |
| `--orm <name>` | Force `mongoose` or `prisma` instead of detecting it |
| `-u, --uri <uri>` | Database connection string (default: from `.env`) |
| `-m, --models <dir>` | Mongoose models folder, `.js` or `.ts`, subfolders included (default: detected) |
| `-c, --count <n>` | Documents to create per model |
| `-i, --include <A,B>` | Only seed these models |
| `-e, --exclude <X,Y>` | Skip these models |
| `--drop` | Empty the seeded collections or tables first |
| `--transactions` | Wrap seeding in a transaction (MongoDB requires a replica set) |
| `--dry-run` | Show sample documents without writing anything |
| `--out <file>` | Save the generated documents as JSON instead of writing them to the database |
| `--seed <n>` | Seed for deterministic fake data |
| `--locale <name>` | [Names and places](#local-names-and-places) of a language or country: `fr`, `en_GM`, ... |
| `--env-file <path>` | Read this file instead of `.env.local` and `.env` |
| `-y, --yes` | Do not ask before seeding a non-local database |
| `--verbose` | Detailed logging |
| `-h, --help` | Show help |

`seedsmith init` accepts `--orm` and `--force` (overwrite an existing config file).

Values can also be written as `--count=25`. An option SeedSmith does not know is an error, and nothing is seeded.

### Optional config file

`seed.config.js` in your project root sets defaults; flags override them. `seedsmith init` creates one for you. It can also be `seed.config.cjs`, `.mjs` or `.ts`.

```js
// seed.config.js
/** @type {import("@alieutech/seedsmith").SeedConfig} */
module.exports = {
  orm: "mongoose", // or "prisma"; detected when omitted
  modelsPath: "./src/models", // Mongoose only; detected when omitted
  docsPerModel: 25,
  includeModels: ["User", "Post"],
  dropBeforeSeed: false,
  useTransactions: false,
  // uri: process.env.SEED_DATABASE_URL, // read from .env when omitted
};
```

For Prisma, if your client needs constructor options (a driver adapter, for example) or is generated to a custom folder, hand it to the CLI. The client brings its own connection, so this cannot be combined with `--uri` or `uri`:

```js
module.exports = {
  orm: "prisma",
  prismaClient: () => require("./src/db").prisma,
};
```

## Library usage

```ts
import mongoose from "mongoose";
import { seedDatabase } from "@alieutech/seedsmith";

await mongoose.connect("mongodb://localhost:27017/mydb");
await seedDatabase(mongoose, {
  // modelsPath: "./models", // optional: if omitted, uses already-registered models
  docsPerModel: 20,
  includeModels: ["User", "Post"],
  dropBeforeSeed: false,
  useTransactions: false,
});
await mongoose.disconnect();
```

Note: SeedSmith inspects models that are registered with the Mongoose instance you pass in. If your models live in files (for example `./models/user.js`), require/import them before calling `seedDatabase`, or pass `modelsPath` to automatically load them. Example:

```ts
// require the model files so they register with mongoose
require("./models/user");
require("./models/post");

// then call seedDatabase
await seedDatabase(mongoose, { docsPerModel: 10 });
```

## Using with Prisma

In a Prisma project the CLI needs no code: run `npx seedsmith`. To seed from your own script, for example `prisma/seed.js`, use `seedPrisma`. It reads your models, enums and relations from Prisma itself, so no Mongoose models are needed:

```ts
import { PrismaClient, Prisma } from "@prisma/client";
import { seedPrisma } from "@alieutech/seedsmith";

const prisma = new PrismaClient();

const summary = await seedPrisma(prisma, {
  datamodel: Prisma.dmmf.datamodel, // optional: read from the client if omitted or incomplete
  docsPerModel: 10, // or { User: 50, Post: 100 }
  includeModels: ["User", "Post"], // Prisma model names
  dropBeforeSeed: true, // deleteMany on the seeded models, dependents first
  useTransactions: false, // wrap the run in prisma.$transaction
  seed: 12345,
});

console.log(summary.inserted); // { User: 10, Post: 10 }
await prisma.$disconnect();
```

How it handles your schema:

- Fields with `@default(...)`, `@updatedAt` or generated values are left for Prisma and the database to fill.
- Foreign keys point at real rows. Related models are seeded first; if a required relation has no row to point at, one is created (and counted in the summary).
- One-to-one relations get a different target row each time.
- Optional relations are left empty when there is nothing to point at, including self relations on the first rows.
- Implicit many-to-many relations (lists on both sides, no foreign key) get 1 to 3 links per row; use [`relations`](#relationships) to change that. A model linked to itself is left alone unless you ask for it.
- If a model's unique constraints cannot be satisfied after a few attempts, seeding of that model stops with a warning.

Verified against Prisma 7 with SQLite. If a client does not carry its schema, pass `datamodel: parsePrismaSchema(text)` with the text of your schema file. On PostgreSQL, a unique-constraint collision inside a transaction aborts the transaction, so prefer `useTransactions: false` there.

### Prisma adapter for `seedDatabase` (legacy)

`createPrismaAdapter` routes the writes of `seedDatabase` to Prisma, but still reads schemas from Mongoose models that mirror your Prisma models. Prefer `seedPrisma` above.

```ts
import { createPrismaAdapter, seedDatabase } from "@alieutech/seedsmith";

const adapter = createPrismaAdapter(prisma, {
  models: [{ name: "user" }, { name: "comment", idField: "commentId" }],
});
await seedDatabase(mongoose, { adapter, docsPerModel: 10 });
```

## Advanced Options

```ts
await seedDatabase(mongoose, {
  modelsPath: "./models", // auto-load model files
  docsPerModel: 20, // or { User: 50, Post: 100 }
  includeModels: ["User", "Post"], // filter models
  excludeModels: ["Log"], // exclude models
  dropBeforeSeed: true, // empty the collections first, keeping their indexes
  useTransactions: true, // wrap in transaction
  seed: 12345, // deterministic faker seed
  verbose: true, // detailed logging
});
```

## Factories for tests

Seeding fills a whole database. In a test you usually want one valid document, right now. A factory gives you that, using the same generator, overrides and ref handling:

```ts
import mongoose from "mongoose";
import { createFactory } from "@alieutech/seedsmith";

const factory = createFactory(mongoose);

const admin = await factory.create("User", { role: "admin" }); // saved document
const post = await factory.create("Post", { author: admin._id });
const comments = await factory.createMany("Comment", 3, { post: post._id });
const draft = await factory.build("Post"); // not saved
```

With Prisma:

```ts
import { PrismaClient, Prisma } from "@prisma/client";
import { createPrismaFactory } from "@alieutech/seedsmith";

const factory = createPrismaFactory(prisma, { datamodel: Prisma.dmmf.datamodel });

const admin = await factory.create("User", { role: "ADMIN" });
const post = await factory.create("Post", { authorId: admin.id });
```

- `create` saves and returns one document or row. The second argument works like [overrides](#overrides): fixed values or functions.
- Required refs and relations are satisfied for you: an existing document is linked if there is one, otherwise one is created, and so on up the chain. Pass the ref yourself to control it.
- `build` writes nothing. With Mongoose it returns an unsaved document and does not read the database, so a required ref holds a placeholder id. With Prisma it returns plain data and links to existing rows only.
- `createFactory(mongoose, { overrides, seed })` sets defaults for every document of a model; per-call values win.
- A unique collision regenerates the document, up to five times.

## Dry run

Preview what SeedSmith would create before it touches your database:

```bash
# from the schemas alone, no database needed
seedsmith --dry-run --models ./models --count 5

# with a connection, refs to models outside the run point at their existing documents
seedsmith --dry-run --uri "$MONGO_URI" --models ./models
```

The CLI prints three sample documents per model. Nothing is inserted and `--drop` is ignored.

From code, pass `dryRun: true` to `seedDatabase` or `seedPrisma` and read the result:

```ts
const summary = await seedDatabase(mongoose, { docsPerModel: 5, dryRun: true });
summary.generated; // { User: 5, Post: 5 }
summary.samples.User; // the documents, as they would be stored
summary.inserted; // { User: 0, Post: 0 }
```

- Mongoose documents are validated the way a save would validate them, so a schema the generator cannot satisfy fails in the dry run too. Unique-index collisions are not detected.
- With Prisma, existing rows are still read so relations can point at them. Keys the database would generate (autoincrement ids, uuids) are shown as placeholders.

### Save to a file

`--out` writes all generated documents to a JSON file, for example as mock data for a frontend or a test. Nothing is written to the database:

```bash
seedsmith --out mocks/data.json --count 50
```

The file holds one list per model: `{ "User": [...], "Post": [...] }`. Ids and big numbers are strings, and dates are ISO strings. An existing file is only overwritten with `--force`.

## Relationships

By default every model gets the same number of documents, linked at random. Use `relations` to say how many each parent has. It works in `seedDatabase`, `seedPrisma` and `seed.config.js`:

```js
// seed.config.js
module.exports = {
  docsPerModel: { User: 10, Tag: 15 },
  relations: {
    User: { Post: { min: 3, max: 5 } }, // each user has 3 to 5 posts
    Post: {
      Comment: { min: 0, max: 8 }, // each post has up to 8 comments
      tags: 3, // each post links to 3 different tags
    },
  },
};
```

The outer key is the parent model. The inner key is one of:

- **The related model**, such as `Post`.
- **The related model and its field**, such as `"Post.author"`, when it refers to the parent more than once (`author` and `editor`).
- **A field on the parent** that holds the relation: a Prisma relation field, a Mongoose virtual, or an array of refs.

Good to know:

- The number of children follows from their parents, so `docsPerModel` and `--count` do not apply to them. Parents are the documents created in this run.
- Only one parent can decide how many children there are. In the example, a comment's author is a random user.
- For arrays of refs and many-to-many relations the count is the number of links, each to a different document.
- When a Mongoose parent also lists its children (`User.posts` next to `Post.author`), that array is filled in to match.

## Realistic values

SeedSmith picks values by reading field names, in `camelCase`, `snake_case` or `kebab-case`:

- **Endings count.** `shippingZipCode` and `zip_code` both get a zip code, `unitPrice` a price, `companyLogoUrl` an image URL.
- **One document is about one person.** `firstName`, `lastName`, `name`, `email` and `username` agree with each other. `managerName` and `managerEmail` describe someone else, and also agree.
- **Models matter.** `name` is a product name in `Product`, a department in `Category`, a company in `Brand` and a person in `User`.
- **Numbers and dates too**, such as `latitude`, `quantity`, `discount`, `dateOfBirth` and `expiresAt`.
- **Dates follow each other.** `updatedAt` is not before `createdAt`, `endDate` not before `startDate`, `deliveredAt` not before `shippedAt`.
- **Emails use reserved domains** (`example.com`, `example.org`, `example.net`), so a test never writes to a real inbox.

Schema rules win: `enum`, `match`, `min`, `max` and length limits are respected. A name SeedSmith does not know gets a few plain words; use an override for those.

## Local names and places

Set `locale` to get the names, towns, phone numbers and companies of a language or country. It works in `seedDatabase`, `seedPrisma`, factories, `seed.config.js`, and on the command line:

```bash
seedsmith --dry-run --locale en_GM
```

```js
{ name: "Nyima Sonko", email: "nyima.sonko8120@example.org", phone: "+220 365 0524",
  address: { city: "Dippa Kunda", state: "Kanifing Municipality", country: "The Gambia" } }
```

SeedSmith includes `en_GM` for The Gambia, and accepts every [locale of Faker](https://fakerjs.dev/guide/localization.html#available-locales), such as `fr`, `fr_SN`, `en_NG`, `pt_BR` or `ja`. `localeNames()` lists them all.

You can also give your own lists. Whatever you leave out comes from `base`, or from English:

```js
// seed.config.js
module.exports = {
  locale: {
    base: "en_GM",
    firstNames: { female: ["Awa", "Binta"], male: ["Modou", "Lamin"] }, // or one list
    lastNames: ["Ceesay", "Jallow"],
    places: [{ city: "Brikama", state: "West Coast Region" }, "Banjul"],
    phoneFormats: ["+220 7## ####"], // each # becomes a digit
  },
};
```

The other keys are `streets`, `zipFormats`, `companies`, `country`, `countryCode` and `currency`.

Good to know:

- With `en_GM` or your own `places`, the city and state in one document belong together. Faker's locales pick them separately.
- Faker's locales differ in how much they cover. What one lacks comes from its language, then from English. With them, `country` and `currency` can be any in the world.
- Free text, such as descriptions, is always English.
- `faker` in [overrides](#overrides) uses the same locale.

## Overrides

By default SeedSmith guesses a value from each field's type and name. Use `overrides` to decide specific fields yourself, with a fixed value or a function. It works the same in `seedDatabase`, `seedPrisma` and `seed.config.js`:

```js
// seed.config.js
module.exports = {
  docsPerModel: 25,
  overrides: {
    User: {
      role: "admin", // fixed value
      sku: (faker) => faker.helpers.fromRegExp("[A-Z]{3}-[0-9]{4}"),
      position: (faker, { index }) => index + 1, // 1, 2, 3, ...
      "address.city": "Banjul", // nested path
      // listed last, so it can read the fields above
      handle: (faker, { doc }) => `${doc.role}-${doc.position}`,
    },
    Post: {
      status: "published",
    },
  },
};
```

- Keys are model names, then field paths (field names for Prisma).
- A function receives `faker` and `{ model, index, doc }`, where `index` counts the documents generated for that model in this run and `doc` is the document so far. It may be async.
- Overrides are applied after the generated values, in the order you list them.
- An override wins over schema defaults, and an overridden ref or foreign key is used as given, so nothing is looked up or created for it.
- Returning `undefined` from a function leaves the field unset.
- If a unique field collides, override functions are called again for that document.

## Supported schema features

- Types: String, Number, Boolean, Date, ObjectId, Decimal128, Buffer, UUID, BigInt, Mixed, Map, arrays of any of these, nested subdocuments and arrays of subdocuments. Fields of any other type are left unset with a warning.
- Validators: `enum`, `min`, `max`, `minlength`, `maxlength`. `match` is best-effort: simple patterns such as `/^\d{5}$/` are satisfied; for complex ones the generated value may fail validation.
- Fields with a schema `default` are left for Mongoose to fill.
- `_id`: String, Number, BigInt and UUID ids are generated; ObjectIds are left to Mongoose.
- Unique indexes, including compound ones: colliding fields are regenerated a few times before seeding fails.
- Discriminators: each model is seeded as its own type.
- Refs of any type follow the `_id` of their target. Referenced models are seeded first. A ref to a model outside the run links to its existing documents; if it has none, optional refs are left empty and required refs get a placeholder id (with a warning).

## Notes

- SeedSmith throws if `NODE_ENV` is `production`.
- Models must register themselves with Mongoose (e.g., `mongoose.model('User', userSchema)`).
- CLI loads `seed.config.js` if present and merges with flags.
- Documents are written in bulk. Mongoose models with save, validate or insertMany hooks are saved one by one so that the hooks run, and so are Prisma models when the client has extensions, the model refers to itself, or the database cannot return created rows (such as MySQL). `useTransactions` also saves Mongoose documents one by one.
- An empty `includeModels` list means "all models".
- The CLI loads `.env.local` and then `.env`; variables that are already set in your shell win.

## Security

- Never hardcode credentials in code or docs. Prefer environment variables (e.g., `MONGO_URI`) or a secrets manager.
- Avoid passing credentials directly in shell history. Use `export MONGO_URI=...` or a `.env` file that is not committed.
- Use a least-privilege database user for seeding (only the necessary permissions for inserts/updates).
- If credentials were exposed, rotate them immediately and revoke any leaked tokens.
- Keep seeding to non-production environments; SeedSmith blocks when `NODE_ENV=production`.

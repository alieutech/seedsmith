# Changelog

## 0.6.0

### Added

- `locale` option for `seedDatabase`, `seedPrisma`, factories and `seed.config.js`, and `--locale` for the CLI: names, places, phone numbers and companies of a language or country, such as `fr` or `pt_BR`.
- `en_GM`, a locale for The Gambia: names, towns with their regions, streets, `+220` phone numbers and the dalasi.
- `locale` also accepts your own lists of names, places, streets, phone formats and companies.
- `--out <file>` saves the generated documents as JSON instead of writing them to the database.

### Changed

- Seeding is much faster: documents are written in bulk, and refs no longer take two queries each. Mongoose models with save, validate or insertMany hooks are still saved one by one, so the hooks run. With Prisma this needs a database that can return the created rows (PostgreSQL, CockroachDB or SQLite), a client without extensions or middleware, and a model that does not refer to itself.
- Dates in one document follow each other: `updatedAt` is not before `createdAt`, `endDate` not before `startDate`, `deliveredAt` not before `shippedAt`. The same `seed` can therefore give different dates than 0.5.0.
- The summary for Mongoose counts documents that were created because a required ref needed one.

### Fixed

- Mongoose models that refer to each other, such as a post with a required author and a user with an optional favorite post, could not be seeded. The optional ref is left empty when the document it needs cannot exist yet.

## 0.5.0

### Added

- `relations` option for `seedDatabase`, `seedPrisma` and `seed.config.js`: `{ User: { Post: { min: 3, max: 5 } } }` gives each user 3 to 5 posts. Also sets the number of links in many-to-many relations and arrays of refs.
- Prisma: implicit many-to-many relations are linked, with 1 to 3 links per row unless `relations` says otherwise.
- Realistic values for many more field names, such as `street`, `state`, `slug`, `zipCode`, `company`, `jobTitle`, `imageUrl`, `latitude`, `quantity` and `dateOfBirth`. Names are matched by their ending, so `shippingZipCode` and `zip_code` work too.
- Names, emails and usernames in one document belong to the same person.
- `name` and `title` depend on the model: a product name in `Product`, a company in `Brand`.
- `parsePrismaSchema(text)` reads a datamodel from the text of a Prisma schema.
- String, Number, BigInt and other custom `_id` types are generated.

### Changed

- Generated data differs from earlier versions, also for the same `seed`. Text is made of English words instead of Latin.
- Emails use `example.com`, `example.org` and `example.net` instead of real mail providers.
- CLI: errors raised by SeedSmith are shown without a stack trace, unless `--verbose` is given.
- CLI: unknown options, missing values and stray arguments are errors. They were ignored, so a typo such as `--dryrun` wrote to the database. `--flag=value` is accepted.
- `dropBeforeSeed` empties MongoDB collections instead of dropping them. Dropping also removed their unique indexes. With `useTransactions`, the deletion is part of the transaction.
- An optional ref that is not an ObjectId is left empty when it cannot be resolved, as ObjectId refs are.
- CLI: `--uri` (or `uri` in the config file) together with `prismaClient` is now an error. The connection string was shown but never applied, so rows could be written to a different database than the one displayed, without confirmation.
- CLI: the confirmation for non-local databases says when `--drop` will delete existing data.
- Prisma adapter: `useTransactions` runs in one interactive transaction. Writes were previously queued until the end, and single inserts and deletes ran outside the transaction.
- Prisma adapter: a row that cannot be inserted is retried with new unique values and then fails the run. It used to be skipped silently.
- `SeedAdapterModel.randomId` and `drop` receive the session as an optional argument.

### Fixed

- Mongoose models with a required ref and a ref to themselves, such as a comment that can reply to a comment, could not be seeded. The first document of a self-referencing model no longer creates an extra one.
- Prisma 7, and Prisma 6 without the Rust engine: seeding and factories failed because these clients leave required flags, defaults and foreign keys out of `Prisma.dmmf.datamodel`. The schema is now read from the client's own copy.
- Transactions failed on a new MongoDB database while indexes were being created, with a misleading "Cannot call abortTransaction" error.
- Collisions on compound unique indexes were retried without changing the fields involved.
- Discriminator models failed with "Discriminator not found".
- Refs stored as a String, Number or UUID got random values instead of the id of a document.
- `seedDatabase` with a non-Mongoose adapter looked up and created referenced rows in MongoDB; it now uses the adapter.
- MongoDB transactions: unique values are checked before each insert, because a duplicate key aborts the transaction and could not be retried.
- A warning is logged when an adapter skips duplicate rows.

## 0.4.0

### Added

- Zero-config CLI: `seedsmith` with no flags detects a Prisma schema or a Mongoose models folder and reads the connection string from `.env.local` or `.env`.
- The CLI seeds Prisma projects (`--orm prisma`, or detected). A client that needs constructor options can be supplied as `prismaClient` in the config file.
- TypeScript model files and `seed.config.ts` are loaded, using the `tsx`, `ts-node` or `esbuild-register` in the project, or Node's own type stripping.
- `seedsmith init` writes a starter config file and adds a `"seed"` script to `package.json`.
- Factories for tests: `createFactory(mongoose)` and `createPrismaFactory(prisma)` with `create`, `createMany` and `build`, which make single documents on demand and create the documents their required refs need.
- New flags: `--orm`, `--env-file`, `--yes`. New config keys: `orm`, `uri`, `prismaClient`. `SeedConfig` type for config files.

### Changed

- When the CLI finds the connection string by itself and it is not a local database, it asks for confirmation before writing; non-interactive runs need `--yes`. A connection string passed with `--uri` is unaffected.
- `modelsPath` now loads model files in subfolders too, and skips `*.test.*`, `*.spec.*` and `*.d.ts` files.
- The CLI uses the `mongoose` installed in the project it runs in, so a globally installed CLI shares one copy with the project's models.
- An empty `includeModels` list now means "all models"; it used to seed nothing.
- CLI errors the user can fix are printed as one line, without a stack trace.

## 0.3.0

### Added

- Dry run: `--dry-run` on the CLI and `dryRun: true` for `seedDatabase` and `seedPrisma` generate and validate documents without writing anything, and return them in `summary.samples`. The CLI no longer needs `--uri` for a dry run.
- `overrides` option for `seedDatabase`, `seedPrisma` and `seed.config.js`: set specific fields to a fixed value or to the result of a function that receives `faker` and `{ model, index, doc }`.

## 0.2.0

### Breaking

- Node.js 20.19 or newer is required (was 18). `@faker-js/faker` 10 is ES-module only and needs it.
- `mongoose` is now an optional peer dependency (`^8.5.2 || ^9.0.0`) instead of a bundled dependency. Install it alongside SeedSmith for Mongoose projects.
- Fields with a schema `default` are no longer generated; Mongoose applies the default itself.
- Documents are inserted one at a time, in order, instead of in a parallel batch.

### Added

- `seedPrisma(prisma, options)`: seeds a Prisma database from the Prisma schema, with no Mongoose models needed. Handles enums, foreign keys, one-to-one relations and self relations.
- Support for typed arrays, nested arrays, subdocuments, arrays of subdocuments, maps, UUID and BigInt in Mongoose schemas.
- `min`, `max`, `minlength`, `maxlength` and simple `match` validators are respected.
- Referenced models are seeded before the models that point at them.
- TypeScript declarations are published, and the package can be loaded with `import` from ES modules.
- CLI: `--help`, and validation of `--count` and `--seed`.
- `PartialInsertError`, so adapters can report how many documents were written before a failure.
- ESLint, and a changelog.

### Fixed

- CLI: `dropBeforeSeed`, `useTransactions` and `verbose` from `seed.config.js` were always overridden to `false`.
- Transactions: batch inserts always fell back to single inserts, and refs created a duplicate stub document for every reference.
- Refs to a model outside the run were filled with ids that pointed at nothing; they now link to existing documents, or are left empty with a warning.
- Prisma adapter: Mongoose model names (`User`) are matched to Prisma delegates (`user`), and `__v` is no longer sent.
- A failed batch could insert some documents twice.
- README: broken code block in the CLI section.

### Security

- `@faker-js/faker` upgraded to 10.x (GHSA-qxc2-j82w-r537) and Jest to 30.x; `npm audit` reports no vulnerabilities.

## 0.1.4

- README, docs and CI/CD updates.

## 0.1.3

- Adapter pattern and Prisma adapter.

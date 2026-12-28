import mongoose from "mongoose";
import { faker } from "@faker-js/faker";
import { createPrismaFactory, seedDatabase } from "../src";
import {
  dateForName,
  generateNamedString,
  numberRangeForName,
  splitWords,
} from "../src/mongoose/fieldNames";

const { Schema } = mongoose;
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const EMAIL = /^[a-z.]+\d{4}@example\.(com|org|net)$/;
const fold = (s: string) => s.normalize("NFD").replace(/[^A-Za-z]/g, "").toLowerCase();

beforeEach(() => void faker.seed(7));

// Several samples, since one could match by chance
const samples = (path: string, model?: string) =>
  Array.from({ length: 25 }, () => generateNamedString(path, { model }));

describe("field names", () => {
  it("are split into words whatever their style", () => {
    expect(splitWords("shippingZipCode")).toEqual(["shipping", "zip", "code"]);
    expect(splitWords("zip_code")).toEqual(["zip", "code"]);
    expect(splitWords("imageURL")).toEqual(["image", "url"]);
    expect(splitWords("URLPath")).toEqual(["url", "path"]);
  });

  it.each<[string, RegExp]>([
    ["shippingZipCode", /^\d{5}(-\d{4})?$/],
    ["zip_code", /^\d{5}(-\d{4})?$/],
    ["postalcode", /^\d{5}(-\d{4})?$/],
    ["slug", /^[a-z0-9]+(-[a-z0-9]+)+$/],
    ["userEmail", EMAIL],
    ["emailAddress", EMAIL],
    ["contact.email", EMAIL],
    ["emails", EMAIL],
    ["website", /^https?:\/\/\S+$/],
    ["coverImageUrl", /^https?:\/\/\S+$/],
    ["avatar", /^https?:\/\/\S+$/],
    ["phoneNumber", /^\(\d{3}\) \d{3}-\d{4}$/],
    ["address.street", /^\d+ \S+/],
    ["countryCode", /^[A-Z]{2}$/],
    ["currency", /^[A-Z]{3}$/],
    ["sku", /^[A-Z]{3}-\d{5}$/],
    ["ipAddress", /^\d+\.\d+\.\d+\.\d+$/],
    ["externalId", /^[0-9a-f-]{36}$/],
    ["status", /^(active|inactive|pending)$/],
  ])("%s gets a matching value", (path, pattern) => {
    for (const value of samples(path)) expect(value).toMatch(pattern);
  });

  it("knows places and businesses", () => {
    const states = new Set(faker.definitions.location.state);
    for (const value of [...samples("state"), ...samples("address.province")]) {
      expect(states).toContain(value);
    }
    const countries = new Set(faker.definitions.location.country);
    for (const value of samples("countryName")) expect(countries).toContain(value);
    const departments = new Set(faker.definitions.commerce.department);
    for (const value of [...samples("name", "Category"), ...samples("categoryName")]) {
      expect(departments).toContain(value);
    }
  });

  it("reads name and title in light of the model", () => {
    const materials = faker.definitions.commerce.product_name.product;
    for (const value of [...samples("name", "Product"), ...samples("title", "Product"), ...samples("productName")]) {
      expect(materials.some((m) => value.endsWith(m))).toBe(true);
    }
    expect(faker.definitions.book.title).toContain(generateNamedString("title", { model: "Book" }));
    // Neither a person nor a known thing
    expect(generateNamedString("tableName")).toMatch(/^[A-Z]\S* [A-Z]\S*$/);
  });

  it("never falls back to Latin", () => {
    const latin = new Set(faker.definitions.lorem.word);
    const english = new Set(Object.values(faker.definitions.word).flat() as string[]);
    for (const path of ["title", "description", "content", "comment", "whatever", "eyeOfNewt"]) {
      for (const value of samples(path, "Post")) {
        const odd = splitWords(value).filter((w) => latin.has(w) && !english.has(w));
        // Short words such as "a" or "in" exist in both languages
        expect(odd.filter((w) => w.length > 4)).toEqual([]);
      }
    }
  });

  it("gives numbers and dates a sensible range", () => {
    expect(numberRangeForName("unitPrice")).toEqual({ min: 1, max: 1000, step: 0.01 });
    expect(numberRangeForName("latitude")).toMatchObject({ min: -90, max: 90 });
    expect(numberRangeForName("releaseYear")!.max).toBe(new Date().getFullYear());
    expect(numberRangeForName("somethingElse")).toBeUndefined();
    const adult = new Date();
    adult.setFullYear(adult.getFullYear() - 17);
    expect(dateForName("dateOfBirth")!.getTime()).toBeLessThan(adult.getTime());
    expect(dateForName("expiresAt")!.getTime()).toBeGreaterThan(Date.now());
    expect(dateForName("createdAt")).toBeUndefined();
  });
});

describe("whole documents", () => {
  afterEach(() => void mongoose.deleteModel(/.*/));

  const sample = async (model: string, docs = 20) =>
    (await seedDatabase(mongoose, { includeModels: [model], docsPerModel: docs, dryRun: true, seed: 3, logger }))
      .samples![model];

  it("are about one person each, and keep other people apart", async () => {
    mongoose.model(
      "User",
      new Schema({
        // email first on purpose: the order of fields must not matter
        email: String,
        firstName: String,
        lastName: String,
        name: String,
        manager_name: String,
        manager_email: String,
        profile: new Schema({ fullName: String }),
        friends: [new Schema({ name: String, email: String })],
      }),
    );
    const users = await sample("User");
    for (const user of users) {
      expect(user.name).toBe(`${user.firstName} ${user.lastName}`);
      expect(user.profile.fullName).toBe(user.name);
      expect(fold(user.email.split("@")[0])).toBe(fold(user.name));
      expect(fold(user.manager_email.split("@")[0])).toBe(fold(user.manager_name));
      for (const friend of user.friends) {
        expect(fold(friend.email.split("@")[0])).toBe(fold(friend.name));
      }
    }
    expect(users.filter((u) => u.manager_name === u.name)).toEqual([]);
    expect(users.flatMap((u) => u.friends.map((f: any) => f.name === u.name))).not.toContain(true);
    expect(new Set(users.map((u) => u.name)).size).toBeGreaterThan(15);
  });

  it("still satisfy the rules in the schema", async () => {
    mongoose.model(
      "Strict",
      new Schema({
        zipCode: { type: String, match: /^[A-Z]\d[A-Z]$/, required: true },
        status: { type: String, enum: ["open", "closed"] },
        company: { type: String, minlength: 40, maxlength: 60 },
        email: { type: String, maxlength: 22 },
        bio: { type: String, minlength: 100, maxlength: 120 },
        latitude: { type: Number, min: 10, max: 12 },
        price: { type: Number, min: 5000 },
        birthDate: { type: Date, min: new Date("1990-01-01"), max: new Date("1991-01-01") },
      }),
    );
    // A dry run validates every document
    const docs = await sample("Strict", 50);
    expect(docs).toHaveLength(50);
    // Fitting a limit must not cut an email in half
    for (const doc of docs) {
      expect(doc.email).toMatch(EMAIL);
      expect(doc.email.length).toBeLessThanOrEqual(22);
    }
  });

  it("come out the same for the same seed", async () => {
    mongoose.model("User", new Schema({ name: String, email: String, city: String, bio: String }));
    const strip = (docs: any[]) => docs.map(({ _id, ...rest }) => rest);
    expect(strip(await sample("User"))).toEqual(strip(await sample("User")));
  });

  it("work the same way for Prisma", async () => {
    const field = (name: string, type = "String") => ({ name, type, kind: "scalar", isRequired: true });
    const factory = createPrismaFactory(
      { $transaction: async (fn: any) => fn({}) },
      {
        logger,
        datamodel: {
          models: [
            { name: "Customer", fields: [field("email"), field("first_name"), field("last_name")] },
            { name: "Product", fields: [field("name"), field("stock", "Int")] },
          ],
        },
      },
    );
    const customer = await factory.build("Customer");
    expect(fold(customer.email.split("@")[0])).toBe(fold(customer.first_name + customer.last_name));
    const product = await factory.build("Product");
    expect(faker.definitions.commerce.product_name.product.some((p) => product.name.endsWith(p))).toBe(true);
    expect(product.stock).toBeLessThanOrEqual(500);
  });
});

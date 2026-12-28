import { faker } from "@faker-js/faker";
import mongoose from "mongoose";
import {
  createFactory,
  createPrismaFactory,
  localeNames,
  parsePrismaSchema,
  seedDatabase,
  seedPrisma,
  type LocaleOption,
} from "../src";
import { gambia } from "../src/locales/gambia";

const { Schema } = mongoose;
const logger = { info() {}, warn() {}, error() {}, debug() {} };
const address = { city: String, state: String, zipCode: String, country: String };

beforeAll(() => {
  mongoose.model(
    "Person",
    new Schema({
      name: String,
      firstName: String,
      lastName: String,
      email: String,
      username: String,
      phone: String,
      street: String,
      company: String,
      currency: String,
      countryCode: String,
      description: String,
      home: address,
      work: address,
    }),
  );
});
afterAll(() => void mongoose.deleteModel(/.*/));

const people = async (locale: LocaleOption | undefined, count = 20, extra = {}) => {
  const { samples } = await seedDatabase(mongoose, {
    dryRun: true,
    docsPerModel: count,
    seed: 5,
    logger,
    locale,
    ...extra,
  });
  return samples!.Person;
};

const regionOf = new Map(
  (gambia.places as { city: string; state: string }[]).map((p) => [p.city, p.state]),
);

describe("locale", () => {
  it("fills in Gambian names, places, phones and money", async () => {
    const { female, male } = gambia.firstNames as { female: string[]; male: string[] };
    const docs = await people("en_GM", 60);
    for (const doc of docs) {
      expect([...female, ...male]).toContain(doc.firstName);
      expect(gambia.lastNames).toContain(doc.lastName);
      expect(doc.name).toBe(`${doc.firstName} ${doc.lastName}`);
      expect(doc.email.toLowerCase()).toContain(doc.lastName.toLowerCase());
      expect(doc.phone).toMatch(/^\+220 [235679]\d\d \d{4}$/);
      expect(gambia.streets!.some((street) => doc.street.includes(street))).toBe(true);
      expect(doc.currency).toBe("GMD");
      expect(doc.countryCode).toBe("GM");
      for (const place of [doc.home, doc.work]) {
        expect(place.country).toBe("The Gambia");
        expect(regionOf.get(place.city)).toBe(place.state);
      }
    }
    // Two addresses in one document are two places
    expect(docs.some((doc) => doc.home.city !== doc.work.city)).toBe(true);
  });

  it("has each Gambian name and town once", () => {
    const { female, male } = gambia.firstNames as { female: string[]; male: string[] };
    for (const list of [female, male, gambia.lastNames!, gambia.streets!]) {
      expect(new Set(list).size).toBe(list.length);
    }
    expect(regionOf.size).toBe(gambia.places!.length);
  });

  it.each(localeNames())("fills in every field for %s", async (locale) => {
    for (const { home, work, ...doc } of await people(locale, 5)) {
      for (const value of [...Object.values({ ...doc }), ...Object.values(home), ...Object.values(work)]) {
        if (typeof value !== "string") continue;
        expect(value.trim()).not.toBe("");
        expect(value).not.toMatch(/undefined|\{\{/);
      }
      expect(doc.email).toMatch(/^[\w.+-]+@example\.(com|org|net)$/);
      expect(doc.description).toMatch(/^[\x20-\x7e]+$/);
    }
  });

  it("puts the family name first where that is the custom", async () => {
    const [japanese] = await people("ja", 1);
    expect(japanese.name).toBe(`${japanese.lastName} ${japanese.firstName}`);
    const [chinese] = await people("zh-cn", 1);
    expect(chinese.name).toBe(`${chinese.lastName}${chinese.firstName}`);
  });

  it("uses your own lists, on top of a base", async () => {
    const docs = await people({
      base: "en_GM",
      firstNames: ["Zed"],
      places: [{ city: "Here", state: "There" }],
      companies: ["Acme {{x}}"],
    });
    for (const doc of docs) {
      expect(doc.firstName).toBe("Zed");
      expect(gambia.lastNames).toContain(doc.lastName);
      expect(doc.home).toMatchObject({ city: "Here", state: "There", country: "The Gambia" });
      expect(doc.company).toBe("Acme x");
    }
    const [plain] = await people({ places: ["Onlytown"] }, 1);
    expect(plain.home.city).toBe("Onlytown");
    expect(plain.home.state).toBeTruthy();
  });

  it("gives overrides a faker with the same locale", async () => {
    const overrides = {
      Person: {
        company: (f: any) => `${f.person.lastName()}|${f.location.city()}|${f.location.countryCode("alpha-3")}`,
      },
    };
    for (const { company } of await people("en_GM", 10, { overrides })) {
      const [name, city, code] = company.split("|");
      expect(gambia.lastNames).toContain(name);
      expect([...regionOf.keys()]).toContain(city);
      expect(code).toBe("GMB");
    }
  });

  it("repeats with a seed, and follows faker's own seed without one", async () => {
    const names = async (extra: object) => (await people("en_GM", 5, extra)).map((d) => d.name);
    expect(await names({ seed: 1 })).toEqual(await names({ seed: 1 }));
    expect(await names({ seed: 1 })).not.toEqual(await names({ seed: 2 }));
    faker.seed(9);
    const first = await names({ seed: undefined });
    faker.seed(9);
    expect(await names({ seed: undefined })).toEqual(first);
  });

  it("keeps factories and runs with different locales apart", async () => {
    const gambian = createFactory(mongoose, { locale: "en_GM", seed: 1 });
    const own = createFactory(mongoose, { locale: { lastNames: ["Onlyname"] }, seed: 1 });
    const built = await Promise.all(
      Array.from({ length: 20 }, (_, i) => (i % 2 ? gambian : own).build("Person")),
    );
    built.forEach((doc: any, i) =>
      i % 2
        ? expect(gambia.lastNames).toContain(doc.lastName)
        : expect(doc.lastName).toBe("Onlyname"),
    );
    // Nothing is left behind for runs without a locale
    expect((await people(undefined, 10)).some((d) => gambia.lastNames!.includes(d.lastName))).toBe(false);
  });

  it("works with seedPrisma and its factory", async () => {
    const datamodel = parsePrismaSchema(
      "model User {\n  id Int @id @default(autoincrement())\n  lastName String\n  city String\n  region String\n}",
    );
    const client = { $transaction: async (fn: any) => fn({}), user: { findMany: async () => [] } };
    const { samples } = await seedPrisma(client, { datamodel, dryRun: true, docsPerModel: 10, locale: "en_GM", logger });
    const built = await createPrismaFactory(client, { datamodel, locale: "en_GM" }).build("User");
    for (const row of [...samples!.User, built]) {
      expect(gambia.lastNames).toContain(row.lastName);
      expect(regionOf.get(row.city)).toBe(row.region);
    }
  });

  it("explains a locale it cannot use", async () => {
    const attempt = (locale: any) => expect(people(locale, 1)).rejects;
    await attempt("en_GMB").toThrow(/Unknown locale 'en_GMB'. Did you mean one of: .*en_GM/);
    await attempt("gm").toThrow(/Did you mean one of: en_GM/);
    await attempt("klingon").toThrow(/Use a language or country/);
    await attempt({ base: "xx" }).toThrow(/Unknown locale 'xx'/);
    await attempt(["fr"]).toThrow(/must be a name/);
    await attempt({ firstName: ["A"] }).toThrow(/Unknown key `locale.firstName`/);
    await attempt({ lastNames: [] }).toThrow(/`locale.lastNames` must be a list of strings/);
    await attempt({ firstNames: { female: ["A"] } }).toThrow(/`locale.firstNames` must be/);
    await attempt({ places: [{ state: "X" }] }).toThrow(/`locale.places` must be/);
    await attempt({ countryCode: "gm" }).toThrow(/two capital letters/);
    await attempt({ currency: { code: "GMD" } }).toThrow(/code, name and symbol/);
  });
});

import mongoose from "mongoose";
import { parsePrismaSchema, seedDatabase, seedPrisma } from "../src";

const { Schema } = mongoose;
const logger = { info() {}, warn() {}, error() {}, debug() {} };
afterEach(() => void mongoose.deleteModel(/.*/));

const generate = async (fields: any, extra = {}) => {
  mongoose.model("Item", new Schema(fields));
  const options = { dryRun: true, docsPerModel: 40, seed: 4, logger, ...extra };
  return (await seedDatabase(mongoose, options)).samples!.Item;
};
const inOrder = (...dates: Date[]) =>
  dates.forEach((date, i) => i && expect(date.getTime()).toBeGreaterThanOrEqual(dates[i - 1].getTime()));

describe("dates in one document", () => {
  it("follow each other the way their names say", async () => {
    const docs = await generate({
      updatedAt: Date,
      createdAt: Date,
      deliveredAt: Date,
      shippedAt: Date,
      end_date: Date,
      start_date: Date,
      booking: { checkOut: Date, checkIn: Date },
    });
    for (const d of docs) {
      inOrder(d.createdAt, d.updatedAt);
      inOrder(d.shippedAt, d.deliveredAt);
      inOrder(d.start_date, d.end_date);
      inOrder(d.booking.checkIn, d.booking.checkOut);
    }
  });

  it("are left alone when they belong to different things", async () => {
    const docs = await generate({ saleEnd: Date, tripStart: Date });
    expect(docs.some((d) => d.saleEnd < d.tripStart)).toBe(true);
    expect(docs.some((d) => d.saleEnd > d.tripStart)).toBe(true);
  });

  it("stay within their own limits, and overrides win", async () => {
    const min = new Date("2030-01-01");
    const fixed = new Date("2001-01-01");
    const docs = await generate(
      { startDate: { type: Date, min }, endDate: Date, createdAt: Date, updatedAt: Date },
      { overrides: { Item: { updatedAt: fixed } } },
    );
    for (const d of docs) {
      expect(d.startDate.getTime()).toBeGreaterThanOrEqual(min.getTime());
      expect(d.updatedAt).toEqual(fixed);
    }
  });

  it("work for Prisma", async () => {
    const datamodel = parsePrismaSchema(
      "model Event {\n  id Int @id @default(autoincrement())\n  endsAt DateTime\n  startsAt DateTime\n}",
    );
    const client = { $transaction: async (fn: any) => fn({}), event: { findMany: async () => [] } };
    const { samples } = await seedPrisma(client, { datamodel, dryRun: true, docsPerModel: 40, logger });
    samples!.Event.forEach((e) => inOrder(e.startsAt, e.endsAt));
  });
});

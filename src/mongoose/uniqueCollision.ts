import type mongoose from "mongoose";

/**
 * Checks a document against the model's unique indexes without writing it.
 * Returns the paths of the first index it would collide on, or null.
 *
 * Partial indexes are treated as covering every document, so this can report a
 * collision the database would accept, but not the reverse.
 */
export async function findUniqueCollision(
  model: mongoose.Model<any>,
  doc: Record<string, any>,
  session: mongoose.ClientSession,
): Promise<string[] | null> {
  // Hydrated so that defaults, casting and setters are applied as in a save
  const instance = new model(doc);
  for (const [keys, options] of model.schema.indexes()) {
    if (!(options as any)?.unique) continue;
    const paths = Object.keys(keys);
    const values = paths.map((path) => instance.get(path));
    // Sparse indexes ignore documents that have none of the fields
    if ((options as any).sparse && values.every((v) => v === undefined)) continue;
    // An index on an array holds one entry per element
    if (values.some((v) => Array.isArray(v) && v.length === 0)) continue;
    const filter = Object.fromEntries(
      paths.map((path, i) => {
        const value = values[i] ?? null;
        return [path, Array.isArray(value) ? { $in: [...value] } : { $eq: value }];
      }),
    );
    if (await model.exists(filter).session(session)) return paths;
  }
  return null;
}

import type mongoose from "mongoose";

/** True when the field is part of a unique index: any one, or one of its own with `alone`. */
export function isInUniqueIndex(
  model: mongoose.Model<any>,
  path: string,
  alone = false,
): boolean {
  return model.schema
    .indexes()
    .some(
      ([keys, options]) =>
        Boolean((options as any)?.unique) &&
        (!alone || Object.keys(keys).length === 1) &&
        Object.keys(keys).some((key) => key === path || key.startsWith(`${path}.`)),
    );
}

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
  if (doc._id !== undefined) {
    const taken = await model.exists({ _id: instance._id }).session(session);
    if (taken) return ["_id"];
  }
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

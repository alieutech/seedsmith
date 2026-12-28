import type mongoose from "mongoose";

// Hooks Mongoose itself registers on every schema (versions 8 and 9)
const OWN_HOOKS = new Set([
  "validateBeforeSave",
  "saveSubdocsPreSave",
  "saveSubdocsPreDeleteOne",
  "saveSubdocsPostSave",
  "saveSubdocsPostDeleteOne",
  "timestampsPreSave",
  "shardingPluginPreSave",
  "shardingPluginPostSave",
  "trackTransactionPreSave",
]);

function hasOwnBehavior(schema: any, seen: Set<any>): boolean {
  if (seen.has(schema)) return false;
  seen.add(schema);
  const hooks = schema.s?.hooks;
  if (!(hooks?._pres instanceof Map) || !(hooks._posts instanceof Map)) return true;
  for (const registered of [hooks._pres, hooks._posts]) {
    for (const event of ["save", "validate", "insertMany"]) {
      for (const hook of registered.get(event) ?? []) {
        if (!OWN_HOOKS.has(hook?.fn?.name)) return true;
      }
    }
  }
  if (schema.options?.validateBeforeSave === false) return true;
  if (schema.methods?.save || schema.statics?.create || schema.statics?.insertMany) {
    return true;
  }
  return (schema.childSchemas ?? []).some((c: any) => hasOwnBehavior(c.schema, seen));
}

/**
 * Whether documents can be written with `insertMany`. That skips save hooks, such as
 * one that hashes a password, so models that have any are saved one by one.
 */
export function canInsertInBulk(model: mongoose.Model<any>): boolean {
  return !hasOwnBehavior(model.schema, new Set());
}

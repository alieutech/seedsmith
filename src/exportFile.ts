import fs from "fs";
import path from "path";
import type { SeedSummary } from "./seed";

/** Refuses early, before any work is done, to write over a file. */
export function checkOutputFile(file: string, force: boolean): void {
  const found = fs.statSync(file, { throwIfNoEntry: false });
  if (found?.isDirectory()) {
    throw new Error(`--out expects a file, but '${file}' is a folder.`);
  }
  if (found && !force) {
    throw new Error(`'${file}' already exists. Add --force to overwrite it.`);
  }
}

/** The generated documents as JSON: ids and big numbers become strings. */
export function toJson(samples: SeedSummary["samples"]): string {
  return JSON.stringify(
    samples ?? {},
    function (this: any, key, value) {
      const raw = this[key];
      if (typeof raw === "bigint") return raw.toString();
      if (raw instanceof Map) return Object.fromEntries(raw);
      if (raw instanceof Uint8Array) return Buffer.from(raw).toString("base64");
      return value;
    },
    2,
  );
}

export function writeOutputFile(file: string, summary: SeedSummary): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, toJson(summary.samples) + "\n");
}

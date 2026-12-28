import type { FieldDescriptor } from "./mongoose/extractSchema";
import { splitWords } from "./mongoose/fieldNames";

// Words for moments that follow each other, earliest first
const SEQUENCES = [
  [["created"], ["published"], ["updated", "modified"], ["archived"], ["deleted"]],
  [["start", "starts", "started", "begin", "begins"], ["end", "ends", "ended", "finish", "finished"]],
  [["ordered"], ["paid"], ["shipped"], ["delivered"], ["returned"]],
  [["opened"], ["resolved"], ["closed"]],
  [["issued"], ["due"]],
  [["departure"], ["arrival"]],
  [["checkin"], ["checkout"]],
  [["from"], ["to", "until"]],
];

function position(path: string): { group: string; rank: number } | undefined {
  const parts = path.split(".");
  const name = parts.pop() ?? "";
  const words = splitWords(name.replace(/check[_-]?(in|out)/i, (_m, way) => `check${way.toLowerCase()}`));
  for (const [sequence, steps] of SEQUENCES.entries()) {
    for (const [rank, names] of steps.entries()) {
      const at = words.findIndex((word) => names.includes(word));
      if (at < 0) continue;
      // What is left must be the same: tripStart goes with tripEnd, not with saleEnd
      const rest = words.filter((word, i) => i !== at && !["at", "on", "date", "time"].includes(word));
      return { group: [...parts, sequence, ...rest].join("."), rank };
    }
  }
  return undefined;
}

/**
 * Puts the generated dates of one document in a sensible order, so that `updatedAt`
 * is not before `createdAt`. Trades values between fields and makes no new ones.
 */
export function orderDates(
  fields: FieldDescriptor[],
  read: (path: string) => unknown,
  write: (path: string, value: Date) => void,
): void {
  const groups = new Map<string, { path: string; rank: number; date: Date }[]>();
  for (const field of fields) {
    // A date with limits of its own has to stay within them
    if (field.instance !== "Date" || field.isArray) continue;
    if (field.min !== undefined || field.max !== undefined) continue;
    const date = read(field.path);
    const found = date instanceof Date && position(field.path);
    if (!found) continue;
    const group = groups.get(found.group) ?? [];
    group.push({ path: field.path, rank: found.rank, date });
    groups.set(found.group, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const dates = group.map((g) => g.date).sort((a, b) => a.getTime() - b.getTime());
    group
      .sort((a, b) => a.rank - b.rank)
      .forEach(({ path }, i) => write(path, dates[i]));
  }
}

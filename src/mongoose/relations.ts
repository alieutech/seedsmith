import type mongoose from "mongoose";
import { isOverridden, type SeedOverrides } from "../overrides";
import {
  checkChildRules,
  readRelations,
  type ChildRule,
  type CountRange,
} from "../relations";
import type { FieldDescriptor, ModelDescriptor } from "./extractSchema";
import { isInUniqueIndex } from "./uniqueCollision";

/** Each parent gets a number of child documents, whose `path` refers to it */
export interface MongooseChildRule extends ChildRule {
  path: string;
  /** Array on the parent that lists the children, filled in afterwards */
  backLink?: string;
}

/** Each document lists a number of different documents in an array of refs */
export interface MongooseLinkRule {
  model: string;
  path: string;
  target: string;
  range: CountRange;
}

export interface MongooseRelationPlan {
  children: MongooseChildRule[];
  links: MongooseLinkRule[];
}

function directRefs(descriptor: ModelDescriptor, target: string): string[] {
  return descriptor.fields
    .filter((f) => !f.isArray && f.ref === target)
    .map((f) => f.path);
}

const arrayTarget = (field: FieldDescriptor | undefined) =>
  field?.isArray ? field.item?.ref : undefined;

/** Works out what the `relations` option means for the models being seeded. */
export function planMongooseRelations(
  option: unknown,
  models: Record<string, mongoose.Model<any>>,
  descriptors: Record<string, ModelDescriptor>,
  overrides: SeedOverrides | undefined,
  warn: (message: string) => void,
): MongooseRelationPlan {
  const children: MongooseChildRule[] = [];
  const links: MongooseLinkRule[] = [];

  for (const { parent, key, range } of readRelations(option)) {
    const label = `relations.${parent}.${key}`;
    const parentDescriptor = descriptors[parent];
    if (!parentDescriptor) {
      warn(`Relations for '${parent}' ignored: it is not being seeded.`);
      continue;
    }

    const ownField = parentDescriptor.fields.find((f) => f.path === key);
    const virtual = (models[parent].schema.virtuals as any)[key]?.options;
    const ownTarget = arrayTarget(ownField);
    let child: string;
    let path: string | undefined;
    if (ownTarget) {
      child = ownTarget;
    } else if (typeof virtual?.ref === "string" && typeof virtual.foreignField === "string") {
      child = virtual.ref;
      path = virtual.foreignField;
    } else {
      const dot = key.indexOf(".");
      child = dot > 0 ? key.slice(0, dot) : key;
      path = dot > 0 ? key.slice(dot + 1) : undefined;
    }

    const descriptor = descriptors[child];
    const backRefs = descriptor ? directRefs(descriptor, parent) : [];
    // An array of refs to documents that do not refer back
    if (ownTarget && !backRefs.length) {
      if (isOverridden(key, overrides?.[parent])) {
        throw new Error(
          `SeedSmith: '${parent}.${key}' is set by both \`relations\` and \`overrides\`. Keep one of them.`,
        );
      }
      links.push({ model: parent, path: key, target: ownTarget, range });
      continue;
    }

    if (!descriptor) {
      if (!models[parent].db.modelNames().includes(child)) {
        throw new Error(
          `SeedSmith: \`${label}\` does not name a related model or a field of '${parent}'.`,
        );
      }
      warn(`\`${label}\` ignored: '${child}' is not being seeded.`);
      continue;
    }
    if (path === undefined) {
      if (!backRefs.length) {
        throw new Error(
          `SeedSmith: \`${label}\` cannot be applied: '${child}' has no field that refers to '${parent}'.`,
        );
      }
      if (backRefs.length > 1) {
        throw new Error(
          `SeedSmith: \`${label}\` is ambiguous. Use one of: ` +
            backRefs.map((ref) => `'${child}.${ref}'`).join(", ") +
            ".",
        );
      }
      path = backRefs[0];
    } else if (!backRefs.includes(path)) {
      throw new Error(
        `SeedSmith: \`${label}\` cannot be applied: '${child}.${path}' does not refer to '${parent}'.`,
      );
    }
    if (isOverridden(path, overrides?.[child])) {
      throw new Error(
        `SeedSmith: '${child}.${path}' is set by both \`relations\` and \`overrides\`. Keep one of them.`,
      );
    }
    if (range.max > 1 && isInUniqueIndex(models[child], path, true)) {
      throw new Error(
        `SeedSmith: \`${label}\` cannot be above 1, because '${child}.${path}' is unique.`,
      );
    }

    // Keep an array on the parent in step, when it is clear which one it is
    const arrays = parentDescriptor.fields.filter((f) => arrayTarget(f) === child);
    const backLink = ownTarget
      ? key
      : arrays.length === 1 && backRefs.length === 1
        ? arrays[0].path
        : undefined;
    children.push({
      parent,
      child,
      key,
      range,
      path,
      backLink:
        backLink && !isOverridden(backLink, overrides?.[parent]) ? backLink : undefined,
    });
  }

  checkChildRules(children);
  return { children, links };
}

import {
  checkChildRules,
  readRelations,
  type ChildRule,
  type CountRange,
} from "../relations";
import type { SeedOverrides } from "../overrides";
import type { PrismaListField, PrismaModelPlan, PrismaRelation } from "./datamodel";

/** Each parent row gets a number of child rows, whose foreign key points at it */
export interface PrismaChildRule extends ChildRule {
  relation: PrismaRelation;
}

/** Each row is connected to a number of different rows of a many-to-many relation */
export interface PrismaLinkRule {
  plan: PrismaModelPlan;
  list: PrismaListField;
  target: PrismaModelPlan;
  range: CountRange;
  /** False when SeedSmith links the relation by itself */
  explicit: boolean;
}

export interface PrismaRelationPlan {
  children: PrismaChildRule[];
  links: PrismaLinkRule[];
}

const DEFAULT_LINKS: CountRange = { min: 1, max: 3 };

// The other side of a list: a foreign key for one-to-many, a list for many-to-many
function foreignKeyFor(plan: PrismaModelPlan, list: PrismaListField, target: PrismaModelPlan) {
  return target.relations.find(
    (r) =>
      r.target === plan.name &&
      r.relationName === list.relationName &&
      r.field !== list.name,
  );
}

function otherList(plan: PrismaModelPlan, list: PrismaListField, target: PrismaModelPlan) {
  return target.lists.find(
    (other) =>
      other.target === plan.name &&
      other.relationName === list.relationName &&
      !(target.name === plan.name && other.name === list.name),
  );
}

/** Works out what the `relations` option means, and which other lists to link. */
export function planPrismaRelations(
  option: unknown,
  plans: Map<string, PrismaModelPlan>,
  included: Set<string>,
  overrides: SeedOverrides | undefined,
  warn: (message: string) => void,
): PrismaRelationPlan {
  const children: PrismaChildRule[] = [];
  const links: PrismaLinkRule[] = [];

  const addLink = (rule: PrismaLinkRule, label: string) => {
    const taken = links.find((l) => {
      const mirror = otherList(rule.plan, rule.list, rule.target);
      return (
        (l.plan === rule.plan && l.list === rule.list) ||
        (l.plan === rule.target && l.list === mirror)
      );
    });
    if (!taken) links.push(rule);
    else if (rule.explicit) {
      throw new Error(
        `SeedSmith: \`${label}\` and \`relations.${taken.plan.name}.${taken.list.name}\` set the two sides of ` +
          "the same relation. Keep one of them.",
      );
    }
  };

  for (const { parent, key, range } of readRelations(option)) {
    const label = `relations.${parent}.${key}`;
    const plan = plans.get(parent);
    if (!plan || !included.has(parent)) {
      warn(`Relations for '${parent}' ignored: it is not being seeded.`);
      continue;
    }

    const dot = key.indexOf(".");
    let list = plan.lists.find((l) => l.name === key);
    const targetName = list?.target ?? (dot > 0 ? key.slice(0, dot) : key);
    const target = plans.get(targetName);
    if (!target) {
      throw new Error(
        `SeedSmith: \`${label}\` does not name a related model or a list field of '${parent}'.`,
      );
    }
    if (!included.has(targetName)) {
      warn(`\`${label}\` ignored: '${targetName}' is not being seeded.`);
      continue;
    }

    let candidates: PrismaRelation[];
    if (list) {
      const relation = foreignKeyFor(plan, list, target);
      candidates = relation ? [relation] : [];
    } else {
      const field = dot > 0 ? key.slice(dot + 1) : undefined;
      candidates = target.relations.filter(
        (r) =>
          r.target === parent &&
          (field === undefined || r.field === field || r.from.includes(field)),
      );
      if (!candidates.length && field === undefined) {
        const lists = plan.lists.filter(
          (l) => l.target === targetName && otherList(plan, l, target),
        );
        if (lists.length === 1) list = lists[0];
      }
    }

    if (candidates.length > 1) {
      throw new Error(
        `SeedSmith: \`${label}\` is ambiguous. Use one of: ` +
          candidates.map((r) => `'${targetName}.${r.field}'`).join(", ") +
          ".",
      );
    }
    if (!candidates.length) {
      if (!list || !otherList(plan, list, target)) {
        throw new Error(
          `SeedSmith: \`${label}\` cannot be applied: '${targetName}' has no matching relation to '${parent}'.`,
        );
      }
      addLink({ plan, list, target, range, explicit: true }, label);
      continue;
    }

    const [relation] = candidates;
    const overridden = [relation.field, ...relation.from].find(
      (field) => overrides?.[targetName]?.[field] !== undefined,
    );
    if (overridden) {
      throw new Error(
        `SeedSmith: '${targetName}.${overridden}' is set by both \`relations\` and \`overrides\`. Keep one of them.`,
      );
    }
    if (relation.unique && range.max > 1) {
      throw new Error(
        `SeedSmith: \`${label}\` cannot be above 1, because each '${parent}' has at most one '${targetName}'.`,
      );
    }
    children.push({ parent, child: targetName, key, range, relation });
  }
  checkChildRules(children);

  // Many-to-many relations have no foreign key to fill in, so link them here
  for (const plan of plans.values()) {
    for (const list of plan.lists) {
      const target = plans.get(list.target);
      // A model linked to itself only makes sense when asked for
      if (!target || target === plan) continue;
      if (!included.has(plan.name) || !included.has(target.name)) continue;
      if (foreignKeyFor(plan, list, target) || !otherList(plan, list, target)) continue;
      const mirror = otherList(plan, list, target)!;
      if (
        overrides?.[plan.name]?.[list.name] !== undefined ||
        overrides?.[target.name]?.[mirror.name] !== undefined
      ) {
        continue;
      }
      addLink({ plan, list, target, range: DEFAULT_LINKS, explicit: false }, "");
    }
  }
  return { children, links };
}

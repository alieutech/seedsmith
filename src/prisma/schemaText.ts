import type { PrismaDatamodel, PrismaField, PrismaModel } from "./datamodel";

const SCALARS = new Set([
  "String",
  "Int",
  "BigInt",
  "Float",
  "Decimal",
  "Boolean",
  "DateTime",
  "Json",
  "Bytes",
]);

interface Block {
  keyword: string;
  name: string;
  lines: string[];
}

// Blanks out comments, and the punctuation in strings, so that brackets and
// slashes inside them are not taken for syntax
function maskText(source: string): string {
  return source.replace(
    /"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (match) =>
      match.startsWith('"')
        ? `"${match.slice(1, -1).replace(/\W/g, "_")}"`
        : match.replace(/[^\n]/g, " "),
  );
}

// Splits a block body into statements; one inside brackets may span several lines
function splitStatements(body: string): string[] {
  const statements: string[] = [];
  let current = "";
  let depth = 0;
  for (const char of body) {
    if (char === "(" || char === "[" || char === "{") depth++;
    if (char === ")" || char === "]" || char === "}") depth--;
    if (char === "\n" && depth <= 0) {
      statements.push(current.trim());
      current = "";
    } else {
      current += char === "\n" ? " " : char;
    }
  }
  statements.push(current.trim());
  return statements.filter(Boolean);
}

function readBlocks(source: string): Block[] {
  const text = maskText(source);
  const blocks: Block[] = [];
  const header = /^[ \t]*(\w+)[ \t]+(\w+)[ \t]*\{/gm;
  let match: RegExpExecArray | null;
  while ((match = header.exec(text))) {
    let depth = 1;
    let end = header.lastIndex;
    while (end < text.length && depth > 0) {
      if (text[end] === "{") depth++;
      if (text[end] === "}") depth--;
      end++;
    }
    blocks.push({
      keyword: match[1],
      name: match[2],
      lines: splitStatements(text.slice(header.lastIndex, end - 1)),
    });
    header.lastIndex = end;
  }
  return blocks;
}

function hasAttribute(attributes: string, name: string): boolean {
  return new RegExp(`(^|[^@\\w.])@${name}(?![\\w.])`).test(attributes);
}

// Field names in a list such as `[a, b(sort: Desc)]`
function readList(text: string | undefined): string[] {
  return (text ?? "")
    .replace(/\([^)]*\)/g, "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

function readField(
  line: string,
  models: Set<string>,
  enums: Set<string>,
): PrismaField | undefined {
  const match = /^(\w+)\s+(Unsupported\([^)]*\)|\w+)\s*(\[\])?(\?)?\s*(.*)$/.exec(
    line,
  );
  if (!match) return undefined;
  const [, name, type, list, optional, attributes] = match;
  // Ignored fields do not exist on the client
  if (hasAttribute(attributes, "ignore")) return undefined;

  const kind = enums.has(type)
    ? "enum"
    : SCALARS.has(type)
      ? "scalar"
      : type.startsWith("Unsupported")
        ? "unsupported"
        : "object";
  const field: PrismaField = {
    name,
    kind,
    type: kind === "unsupported" ? "Unsupported" : type,
    isList: Boolean(list),
    isRequired: !optional,
    isUnique: hasAttribute(attributes, "unique"),
    isId: hasAttribute(attributes, "id"),
    hasDefaultValue: hasAttribute(attributes, "default"),
    isUpdatedAt: hasAttribute(attributes, "updatedAt"),
  };
  const native = /@\w+\.(ObjectId|Uuid)\b/.exec(attributes);
  if (native) field.nativeType = [native[1], []];
  if (kind === "object" && models.has(type)) {
    const name = /@relation\(\s*(?:name\s*:\s*)?"(\w*)"|@relation\(.*?[,\s]name\s*:\s*"(\w*)"/.exec(
      attributes,
    );
    field.relationName = name?.[1] ?? name?.[2];
    field.relationFromFields = readList(
      /\bfields\s*:\s*\[([^\]]*)\]/.exec(attributes)?.[1],
    );
    field.relationToFields = readList(
      /\breferences\s*:\s*\[([^\]]*)\]/.exec(attributes)?.[1],
    );
  }
  return field;
}

/**
 * Reads the models and enums out of the text of a Prisma schema. Covers what
 * seeding needs, and expects a schema that Prisma itself accepts.
 */
export function parsePrismaSchema(source: string): PrismaDatamodel {
  const blocks = readBlocks(source);
  const modelBlocks = blocks.filter((b) => b.keyword === "model");
  const enumBlocks = blocks.filter((b) => b.keyword === "enum");
  const modelNames = new Set(modelBlocks.map((b) => b.name));
  const enumNames = new Set(enumBlocks.map((b) => b.name));

  const models: PrismaModel[] = [];
  for (const block of modelBlocks) {
    const model = {
      name: block.name,
      fields: [] as PrismaField[],
      primaryKey: null as { fields: string[] } | null,
      uniqueFields: [] as string[][],
    };
    let ignored = false;
    for (const line of block.lines) {
      if (!line.startsWith("@@")) {
        const field = readField(line, modelNames, enumNames);
        if (field) model.fields.push(field);
        continue;
      }
      if (/^@@ignore\b/.test(line)) ignored = true;
      const key = /^@@(id|unique)\s*\([^[]*\[([^\]]*)\]/.exec(line);
      if (key?.[1] === "id") model.primaryKey = { fields: readList(key[2]) };
      if (key?.[1] === "unique") model.uniqueFields.push(readList(key[2]));
    }
    // Ignored models have no delegate on the client
    if (!ignored) models.push(model);
  }

  return {
    models,
    enums: enumBlocks.map((block) => ({
      name: block.name,
      values: block.lines
        .filter((line) => !line.startsWith("@@"))
        .map((line) => ({ name: line.split(/\s/)[0] })),
    })),
  };
}

// Recent Prisma clients carry a datamodel without required flags, defaults or foreign keys
function isComplete(datamodel: PrismaDatamodel | undefined): boolean {
  if (!datamodel?.models) return false;
  const fields = Object.values(
    datamodel.models as Record<string, Omit<PrismaModel, "name">>,
  ).flatMap((model) => [...model.fields]);
  return !fields.length || fields.some((f) => f.isRequired !== undefined);
}

/**
 * Finds a full description of the Prisma schema: the one given, the one the
 * client carries, or one read from the schema text (the client's copy, or `schemaText`).
 */
export function resolveDatamodel(
  prisma: any,
  given?: PrismaDatamodel,
  schemaText?: string,
): PrismaDatamodel {
  if (given && isComplete(given)) return given;
  const text = prisma?._engineConfig?.inlineSchema ?? schemaText;
  if (typeof text === "string") {
    const parsed = parsePrismaSchema(text);
    if ((parsed.models as readonly PrismaModel[]).length) return parsed;
  }
  const runtime = prisma?._runtimeDataModel;
  if (runtime && isComplete(runtime)) return runtime;
  throw new Error(
    "SeedSmith: Could not read the Prisma schema. Pass `datamodel: Prisma.dmmf.datamodel` in the options, or, " +
      "if your Prisma version leaves details out of it, `datamodel: parsePrismaSchema(text)` with the text of your schema file.",
  );
}

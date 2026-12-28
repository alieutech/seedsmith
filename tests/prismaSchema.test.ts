import { parsePrismaSchema } from "../src";
import { resolveDatamodel } from "../src/prisma/schemaText";

const schema = `
generator client { 
  provider = "prisma-client-js"
}
// model Commented { id Int @id }
/// Documentation with a { brace
enum Role {
  USER  @map("user") // the default
  ADMIN
  @@map("roles")
}
model User {
  id      Int     @id @default(autoincrement())
  email   String  @unique @db.VarChar(200)
  note    String? @default("a } brace, // not a comment and @unique")
  role    Role
  tags    String[]
  ref     String  @db.Uuid
  geo     Unsupported("point")?
  secret  String  @ignore
  touched DateTime @updatedAt
  posts   Post[]
}
/* model Gone {
  id Int @id
} */
model Post {
  a Int
  b Int
  userId Int
  user User @relation(
    fields: [userId],
    references: [id],
    onDelete: Cascade
  )
  @@id([a, b(sort: Desc)])
  @@unique(name: "one", fields: [userId, a])
}
model Hidden {
  id Int @id
  @@ignore
}
`;

describe("parsePrismaSchema", () => {
  const parsed = parsePrismaSchema(schema) as any;
  const field = (model: string, name: string) =>
    parsed.models
      .find((m: any) => m.name === model)
      .fields.find((f: any) => f.name === name);

  it("reads models and enums, skipping comments and ignored parts", () => {
    expect(parsed.models.map((m: any) => m.name)).toEqual(["User", "Post"]);
    expect(parsed.enums).toEqual([
      { name: "Role", values: [{ name: "USER" }, { name: "ADMIN" }] },
    ]);
    expect(field("User", "secret")).toBeUndefined();
  });

  it("reads field types and attributes", () => {
    expect(field("User", "id")).toMatchObject({ kind: "scalar", type: "Int", isId: true, isRequired: true, hasDefaultValue: true });
    expect(field("User", "email")).toMatchObject({ isUnique: true, hasDefaultValue: false });
    expect(field("User", "note")).toMatchObject({ isRequired: false, isUnique: false, hasDefaultValue: true });
    expect(field("User", "role")).toMatchObject({ kind: "enum", type: "Role" });
    expect(field("User", "tags")).toMatchObject({ isList: true });
    expect(field("User", "ref").nativeType[0]).toBe("Uuid");
    expect(field("User", "geo")).toMatchObject({ kind: "unsupported", type: "Unsupported", isRequired: false });
    expect(field("User", "touched")).toMatchObject({ isUpdatedAt: true });
  });

  it("reads relations and compound keys", () => {
    expect(field("Post", "user")).toMatchObject({ kind: "object", relationFromFields: ["userId"], relationToFields: ["id"] });
    expect(field("User", "posts")).toMatchObject({ relationFromFields: [], isList: true });
    const post = parsed.models[1];
    expect(post.primaryKey).toEqual({ fields: ["a", "b"] });
    expect(post.uniqueFields).toEqual([["userId", "a"]]);
  });
});

describe("resolveDatamodel", () => {
  const pruned = { models: { User: { fields: [{ name: "id", kind: "scalar", type: "Int" }] } } };

  it("falls back to the schema text when the datamodel lacks details", () => {
    const client = { _runtimeDataModel: pruned, _engineConfig: { inlineSchema: schema } };
    expect(resolveDatamodel(client, pruned)).toEqual(parsePrismaSchema(schema));
    expect(resolveDatamodel({}, pruned, schema)).toEqual(parsePrismaSchema(schema));
  });

  it("refuses to guess when no complete description is available", () => {
    expect(() => resolveDatamodel({ _runtimeDataModel: pruned })).toThrow(/parsePrismaSchema/);
  });
});

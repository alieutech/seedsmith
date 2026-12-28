import { currentSource, english, faker, withSource, type Place } from "../random";

interface Person {
  firstName: string;
  lastName: string;
}

/** What is known about the document a field belongs to, besides the field itself. */
export interface NameContext {
  /** Name of the model being generated */
  model?: string;
  /** Fields the current subdocument is nested in, outermost first */
  parents?: string[];
  /** People already invented for this document, so that name and email agree */
  people?: Map<string, Person>;
  /** Places already picked for this document, so that city and state agree */
  places?: Map<string, Place>;
}

/** Splits "shippingZipCode", "zip_code" or "imageURL" into lower-case words. */
export function splitWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function singular(word: string): string {
  if (/ies$/.test(word) && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(ss|us|is)$/.test(word)) return word;
  if (/(ch|sh|ss|x)es$/.test(word)) return word.slice(0, -2);
  return word.replace(/s$/, "");
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const oneOf = <T>(values: readonly T[]) => faker.helpers.arrayElement(values);
const code = (length: number) =>
  faker.string.alphanumeric({ length, casing: "upper" });

function titleWords(): string {
  return `${capitalize(english.word.adjective())} ${capitalize(english.word.noun())}`;
}

function sentence(): string {
  const { adjective, noun, verb, adverb } = english.word;
  return oneOf([
    () => `The ${adjective()} ${noun()} will ${adverb()} ${verb()} the ${noun()}.`,
    () => `Every ${noun()} can ${verb()} the ${adjective()} ${noun()}.`,
    () => `Most people ${adverb()} ${verb()} their ${noun()} before the ${noun()}.`,
    () => `This ${noun()} should ${verb()} the ${adjective()} ${noun()} ${adverb()}.`,
  ])();
}

function sentences(min: number, max: number): string {
  return faker.helpers.multiple(sentence, { count: { min, max } }).join(" ");
}

function headline(): string {
  const { adjective, noun, verb } = english.word;
  return oneOf([
    () => `How to ${verb()} the ${adjective()} ${noun()}`,
    () => `The ${adjective()} ${noun()} and the ${noun()}`,
    () => `Why every ${noun()} needs the ${adjective()} ${noun()}`,
    () => `${capitalize(adjective())} ${noun()}: what to know about the ${noun()}`,
  ])();
}

const company = () => faker.company.name();
const product = () => faker.commerce.productName();
const url = () => faker.internet.url();
const image = () => faker.image.url();
const avatar = () => faker.image.avatar();
const phone = () => {
  try {
    return faker.phone.number({ style: "national" });
  } catch {
    return faker.phone.number(); // the locale has no national format
  }
};
const street = () => faker.location.streetAddress();
const zip = () => faker.location.zipCode();
const state = () => faker.location.state();
const jobTitle = () => faker.person.jobTitle();
const token = () => faker.string.alphanumeric(32);
const shortText = () => sentences(1, 2);
const longText = () => sentences(4, 8);

type Generator = () => string;

// Keys are the words of a field name joined together. A field uses the longest
// key its name ends with, so "shippingZipCode" is a "zipcode".
const STRINGS: Record<string, Generator> = {
  password: () => faker.internet.password({ length: 12 }),
  passwordhash: () => faker.string.alphanumeric(60),
  // contact
  phone,
  phonenumber: phone,
  mobile: phone,
  mobilenumber: phone,
  telephone: phone,
  fax: phone,
  whatsapp: phone,
  // web
  url,
  uri: url,
  link: url,
  website: url,
  homepage: url,
  domain: () => faker.internet.domainName(),
  hostname: () => faker.internet.domainName(),
  ip: () => faker.internet.ipv4(),
  ipaddress: () => faker.internet.ipv4(),
  macaddress: () => faker.internet.mac(),
  useragent: () => faker.internet.userAgent(),
  slug: () =>
    faker.helpers.slugify(`${titleWords()} ${english.word.noun()}`).toLowerCase(),
  // images
  avatar,
  avatarurl: avatar,
  profilepicture: avatar,
  profileimage: avatar,
  profilephoto: avatar,
  image,
  imageurl: image,
  photo: image,
  photourl: image,
  picture: image,
  pictureurl: image,
  thumbnail: image,
  thumbnailurl: image,
  logo: image,
  logourl: image,
  banner: image,
  cover: image,
  // places
  address: street,
  addressline: street,
  address1: street,
  addressline1: street,
  street,
  streetaddress: street,
  streetname: () => faker.location.street(),
  address2: () => faker.location.secondaryAddress(),
  addressline2: () => faker.location.secondaryAddress(),
  apartment: () => faker.location.secondaryAddress(),
  city: () => faker.location.city(),
  town: () => faker.location.city(),
  county: () => faker.location.county(),
  state,
  province: state,
  region: state,
  country: () => faker.location.country(),
  countrycode: () => faker.location.countryCode(),
  zip,
  zipcode: zip,
  postcode: zip,
  postalcode: zip,
  timezone: () => faker.location.timeZone(),
  location: () => `${faker.location.city()}, ${faker.location.country()}`,
  // work and business
  company,
  organization: company,
  organisation: company,
  employer: company,
  vendor: company,
  supplier: company,
  manufacturer: company,
  brand: company,
  jobtitle: jobTitle,
  job: jobTitle,
  position: jobTitle,
  occupation: jobTitle,
  profession: jobTitle,
  department: () => faker.commerce.department(),
  category: () => faker.commerce.department(),
  product,
  sku: () => `${faker.string.alpha({ length: 3, casing: "upper" })}-${faker.string.numeric(5)}`,
  barcode: () => faker.string.numeric(13),
  isbn: () => faker.commerce.isbn(),
  currency: () => faker.finance.currencyCode(),
  currencycode: () => faker.finance.currencyCode(),
  iban: () => faker.finance.iban(),
  accountnumber: () => faker.finance.accountNumber(),
  ordernumber: () => code(10),
  invoicenumber: () => code(10),
  trackingnumber: () => code(12),
  serialnumber: () => code(12),
  reference: () => code(10),
  code: () => code(8),
  // people
  gender: () => faker.person.sex(),
  sex: () => faker.person.sex(),
  bio: () => faker.person.bio(),
  language: () => faker.location.language().name,
  languagecode: () => faker.location.language().alpha2,
  // text
  title: headline,
  subtitle: headline,
  headline,
  heading: headline,
  subject: headline,
  description: longText,
  content: () => sentences(8, 16),
  body: () => sentences(8, 16),
  text: longText,
  about: longText,
  summary: shortText,
  excerpt: shortText,
  caption: sentence,
  comment: shortText,
  message: shortText,
  note: sentence,
  review: shortText,
  feedback: shortText,
  reason: sentence,
  question: () => `How do you ${english.word.verb()} the ${english.word.adjective()} ${english.word.noun()}?`,
  answer: shortText,
  // small vocabularies
  status: () => oneOf(["active", "inactive", "pending"]),
  role: () => oneOf(["user", "editor", "admin"]),
  color: () => faker.color.human(),
  colour: () => faker.color.human(),
  colorcode: () => faker.color.rgb(),
  hexcolor: () => faker.color.rgb(),
  tag: () => english.word.noun(),
  keyword: () => english.word.noun(),
  type: () => english.word.noun(),
  kind: () => english.word.noun(),
  genre: () => faker.music.genre(),
  // technical
  id: () => faker.string.uuid(),
  uuid: () => faker.string.uuid(),
  guid: () => faker.string.uuid(),
  token,
  apikey: token,
  secret: token,
  hash: token,
  version: () => faker.system.semver(),
  filename: () => faker.system.commonFileName(),
  filepath: () => faker.system.filePath(),
  mimetype: () => faker.system.mimeType(),
};

// What the "name" or "title" of these things looks like; anything else is a person
const THINGS: Record<string, Generator> = {
  product,
  item: product,
  company,
  organization: company,
  organisation: company,
  business: company,
  brand: company,
  vendor: company,
  supplier: company,
  shop: company,
  store: company,
  bank: company,
  category: () => faker.commerce.department(),
  department: () => faker.commerce.department(),
  city: () => faker.location.city(),
  town: () => faker.location.city(),
  country: () => faker.location.country(),
  state,
  region: state,
  language: () => faker.location.language().name,
  currency: () => faker.finance.currencyName(),
  book: () => faker.book.title(),
  song: () => faker.music.songName(),
  track: () => faker.music.songName(),
  album: () => faker.music.album(),
  artist: () => faker.music.artist(),
  genre: () => faker.music.genre(),
  dish: () => faker.food.dish(),
  recipe: () => faker.food.dish(),
  meal: () => faker.food.dish(),
  ingredient: () => faker.food.ingredient(),
  animal: () => faker.animal.petName(),
  pet: () => faker.animal.petName(),
  vehicle: () => faker.vehicle.vehicle(),
  car: () => faker.vehicle.vehicle(),
  job: jobTitle,
  position: jobTitle,
  color: () => faker.color.human(),
  tag: () => english.word.noun(),
  file: () => faker.system.commonFileName(),
  ...Object.fromEntries(
    [
      "team", "project", "event", "group", "role", "course", "campaign", "channel",
      "room", "plan", "task", "collection", "service", "feature", "badge", "game",
      "playlist", "warehouse", "branch", "school", "venue", "workspace", "board", "list",
    ].map((thing) => [thing, titleWords]),
  ),
};

const PEOPLE = new Set([
  "full", "display", "legal", "preferred", "user", "customer", "client", "author", "owner",
  "contact", "employee", "student", "teacher", "patient", "doctor", "recipient", "sender",
  "guardian", "parent", "mother", "father", "spouse", "manager", "driver", "player", "coach",
  "member", "buyer", "seller", "guest", "host", "holder", "person", "admin", "billing",
  "shipping", "emergency", "creator", "reviewer", "assignee", "leader", "director",
]);

// Words that say nothing about whose name or email it is
const SAME_PERSON = new Set([
  "user", "profile", "personal", "account", "name", "details", "info", "contact",
  "primary", "work", "home", "full", "display", "login",
]);

const PERSON_PARTS: Record<string, (person: Person, maxLength?: number) => string> = {
  firstname: (p) => p.firstName,
  givenname: (p) => p.firstName,
  forename: (p) => p.firstName,
  lastname: (p) => p.lastName,
  surname: (p) => p.lastName,
  familyname: (p) => p.lastName,
  middlename: () => faker.person.middleName(),
  email: personEmail,
  emailaddress: personEmail,
  mail: personEmail,
  username: personUsername,
  nickname: personUsername,
  handle: personUsername,
  login: personUsername,
};

// Reserved domains, so that a test mail never reaches a stranger's inbox
function personEmail({ firstName, lastName }: Person, maxLength = 100): string {
  const [first, last] = [firstName, lastName].map((part) =>
    part.normalize("NFD").replace(/[^A-Za-z]/g, "").toLowerCase(),
  );
  const ending = `${faker.string.numeric(4)}@${oneOf(["example.com", "example.org", "example.net"])}`;
  // Shorten the name when space is tight; the domain has to stay whole
  const room = Math.max(1, maxLength - ending.length);
  const full = [first, last].filter(Boolean).join(".") || "user";
  const local = full.length <= room ? full : `${first.charAt(0)}${last}`.slice(0, room);
  return `${local}${ending}`;
}

function personUsername(person: Person): string {
  const name = faker.internet.username(person).replace(/[^\w.-]/g, "");
  return /[A-Za-z]/.test(name) ? name : `user${faker.string.numeric(5)}`;
}

function personFor(owner: string[], ctx: NameContext): Person {
  const key = owner.filter((word) => !SAME_PERSON.has(word)).join(" ");
  let person = ctx.people?.get(key);
  if (!person) {
    const sex = currentSource().matchSex ? faker.person.sexType() : undefined;
    person = {
      firstName: faker.person.firstName(sex),
      lastName: faker.person.lastName(sex),
    };
    ctx.people?.set(key, person);
  }
  return person;
}

function fullName({ firstName, lastName }: Person): string {
  const { familyNameFirst } = currentSource();
  return familyNameFirst === undefined
    ? `${firstName} ${lastName}`
    : `${lastName}${familyNameFirst}${firstName}`;
}

const STATE_KEYS = new Set(["state", "province", "region"]);
const CITY_KEYS = new Set(["city", "town"]);

// With known towns, the city and state of one address belong together
function placePart(key: string, owner: string[], ctx: NameContext): string | undefined {
  const { places } = currentSource();
  if (!places) return undefined;
  if (key === "location") return `${oneOf(places).city}, ${faker.location.country()}`;
  if (!CITY_KEYS.has(key) && !STATE_KEYS.has(key)) return undefined;
  const id = owner.join(" ");
  let place = ctx.places?.get(id);
  if (!place) {
    place = oneOf(places);
    ctx.places?.set(id, place);
  }
  return CITY_KEYS.has(key) ? place.city : place.state;
}

const has = (record: object, key: string) =>
  Object.prototype.hasOwnProperty.call(record, key);

// The longest key the words end with, and the words before it
function findSuffix(words: string[], record: object) {
  for (let i = 0; i < words.length; i++) {
    const key = words.slice(i).join("");
    if (has(record, key)) return { key, before: words.slice(0, i) };
  }
  return undefined;
}

/** Generates a string that suits a field's name. `path` may be nested, as in "address.city". */
export function generateNamedString(
  path: string,
  ctx: NameContext = {},
  maxLength?: number,
): string {
  try {
    return namedString(path, ctx, maxLength);
  } catch (e) {
    // Some locales declare that a thing does not exist there, such as zip codes
    const source = currentSource();
    if (source.faker === source.english) throw e;
    return withSource({ faker: source.english, english: source.english }, () =>
      namedString(path, ctx, maxLength),
    );
  }
}

function namedString(
  path: string,
  ctx: NameContext,
  maxLength?: number,
): string {
  const segments = [...(ctx.parents ?? []), ...path.split(".")];
  const last = segments.pop() ?? "";
  const parentWords = segments.flatMap(splitWords);
  // "tags" holds a list of tags
  let words = splitWords(last);
  if (words.length && !findSuffix(words, STRINGS)) {
    words = [...words.slice(0, -1), singular(words[words.length - 1])];
  }

  // { name: { first, last } }
  const inName = parentWords[parentWords.length - 1] === "name";
  if (inName && ["first", "last", "middle"].includes(words.join(""))) {
    words = [...words, "name"];
  }

  const part = findSuffix(words, PERSON_PARTS);
  if (part) {
    const owner = personFor([...parentWords, ...part.before], ctx);
    return PERSON_PARTS[part.key](owner, maxLength);
  }

  // Whatever the document describes: the field it is nested in, or the model
  const subject = singular(
    parentWords[parentWords.length - 1] ??
      splitWords(ctx.model ?? "").pop() ??
      "",
  );

  const found = findSuffix(words, STRINGS);
  if (found && !found.before.length) {
    if (found.key === "title" && has(THINGS, subject)) return THINGS[subject]();
    if (found.key === "title" && PEOPLE.has(subject)) return jobTitle();
    if (found.key === "description" && ["product", "item"].includes(subject)) {
      return faker.commerce.productDescription();
    }
  }
  if (found) {
    return (
      placePart(found.key, [...parentWords, ...found.before], ctx) ??
      STRINGS[found.key]()
    );
  }

  if (words.join("") === "fullname" || words[words.length - 1] === "name") {
    const prefix = words.length > 1 ? words[words.length - 2] : undefined;
    const thing = prefix ?? subject;
    if (has(THINGS, thing)) return THINGS[thing]();
    // "tableName" or "className" is not a person's name
    if (prefix && !PEOPLE.has(prefix) && words.join("") !== "fullname") {
      return titleWords();
    }
    const person = personFor([...parentWords, ...words.slice(0, -1)], ctx);
    return fullName(person);
  }

  return english.word.words({ count: { min: 2, max: 4 } });
}

/** More text of the same kind, for a value that is shorter than its field allows. */
export function extendText(value: string): string {
  return /[.!?]$/.test(value)
    ? `${value} ${sentence()}`
    : `${value} ${english.word.noun()}`;
}

export interface NumberRange {
  min: number;
  max: number;
  step?: number;
}

const MONEY: NumberRange = { min: 1, max: 1000, step: 0.01 };
const PERCENT: NumberRange = { min: 0, max: 100 };
const SIZE: NumberRange = { min: 1, max: 200, step: 0.1 };

const NUMBERS: Record<string, NumberRange> = {
  price: MONEY,
  amount: MONEY,
  total: MONEY,
  subtotal: MONEY,
  cost: MONEY,
  fee: MONEY,
  tax: MONEY,
  balance: MONEY,
  salary: { min: 25000, max: 150000 },
  age: { min: 18, max: 80 },
  rating: { min: 0, max: 5, step: 0.1 },
  stars: { min: 1, max: 5 },
  score: PERCENT,
  percent: PERCENT,
  percentage: PERCENT,
  progress: PERCENT,
  discount: { min: 0, max: 50 },
  quantity: { min: 1, max: 10 },
  qty: { min: 1, max: 10 },
  stock: { min: 0, max: 500 },
  latitude: { min: -90, max: 90, step: 0.000001 },
  lat: { min: -90, max: 90, step: 0.000001 },
  longitude: { min: -180, max: 180, step: 0.000001 },
  lng: { min: -180, max: 180, step: 0.000001 },
  lon: { min: -180, max: 180, step: 0.000001 },
  weight: SIZE,
  height: SIZE,
  width: SIZE,
  length: SIZE,
  duration: { min: 1, max: 180 },
  minutes: { min: 1, max: 60 },
  hours: { min: 1, max: 24 },
  month: { min: 1, max: 12 },
  port: { min: 1024, max: 65535 },
};

/** The range numbers in a field usually have, going by its name. */
export function numberRangeForName(path: string): NumberRange | undefined {
  const words = splitWords(path.split(".").pop() ?? "");
  if (words[words.length - 1] === "year") {
    const now = new Date().getFullYear();
    return words.includes("birth")
      ? { min: now - 80, max: now - 18 }
      : { min: 1990, max: now };
  }
  const found = findSuffix(words, NUMBERS);
  return found && NUMBERS[found.key];
}

/** A date that suits the field's name, or undefined when the name says nothing. */
export function dateForName(path: string): Date | undefined {
  const words = splitWords(path.split(".").pop() ?? "");
  const mentions = (...options: string[]) => options.some((w) => words.includes(w));
  if (mentions("birth", "birthday", "birthdate", "dob", "born")) {
    return faker.date.birthdate();
  }
  if (mentions("expires", "expiry", "expiration", "due", "deadline", "scheduled", "renews")) {
    return faker.date.soon({ days: 90 });
  }
  return undefined;
}

import { MongoClient, ObjectId } from "mongodb";

// A thin layer over the official MongoDB driver. It keeps the small collection
// API the app grew up with under monk (`insert`, `update`, `remove`, `find`,
// `findOne`, `createIndex`, plus `_id` string casting) so route and service code
// stays unchanged, while the driver underneath is one we can keep patched.

function toObjectId(value) {
  if (value == null) return new ObjectId();
  // createFromHexString throws on malformed input, which callers already catch
  // and report as a failed request.
  return typeof value === "string" ? ObjectId.createFromHexString(value) : value;
}

// Operators whose operand is a single id, and those whose operand is a list.
const ID_OPERATORS = ["$eq", "$ne", "$gt", "$gte", "$lt", "$lte"];
const ID_LIST_OPERATORS = ["$in", "$nin"];

function isPlainObject(value) {
  return (
    value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
  );
}

function castIdCondition(value) {
  if (!isPlainObject(value)) return toObjectId(value);
  const out = { ...value };
  for (const op of ID_OPERATORS) if (op in out) out[op] = toObjectId(out[op]);
  for (const op of ID_LIST_OPERATORS) if (op in out) out[op] = out[op].map(toObjectId);
  return out;
}

// Casts `_id` values in a query to ObjectId, including every comparison operator
// applied to it. Returns a new object rather than mutating the caller's query.
export function castIds(obj) {
  if (Array.isArray(obj)) return obj.map(castIds);
  if (!isPlainObject(obj)) return obj;

  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    out[key] = key === "_id" && value ? castIdCondition(value) : castIds(value);
  }
  return out;
}

class Collection {
  constructor(collection) {
    this.collection = collection;
  }

  async find(query = {}, options = {}) {
    return this.collection.find(castIds(query), options).toArray();
  }

  async findOne(query = {}, options = {}) {
    return (await this.collection.find(castIds(query), options).limit(1).toArray())[0] ?? null;
  }

  async insert(doc, options = {}) {
    if (Array.isArray(doc)) {
      if (!doc.length) return [];
      await this.collection.insertMany(doc, options);
      return doc;
    }
    // The driver assigns `_id` onto the document it is given.
    await this.collection.insertOne(doc, options);
    return doc;
  }

  update(query, update, options = {}) {
    const method = options.multi ? "updateMany" : "updateOne";
    return this.collection[method](castIds(query), update, options);
  }

  remove(query, options = {}) {
    return this.collection.deleteMany(castIds(query), options);
  }

  createIndex(fields, options = {}) {
    return this.collection.createIndex(fields, options);
  }
}

export function connectDb({ username, password, host, name, port = 27017 }) {
  const uri = `mongodb://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}/${name}?authSource=admin`;
  // Fail server selection quickly so an unreachable database surfaces as an
  // error within seconds (and /health answers 503) rather than hanging for the
  // driver's 30s default.
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  const collections = new Map();

  return {
    get(collectionName) {
      if (!collections.has(collectionName)) {
        collections.set(collectionName, new Collection(client.db(name).collection(collectionName)));
      }
      return collections.get(collectionName);
    },
    // Resolves once the database answers a ping. connect() is idempotent and
    // re-attempts after a failure, so a database that was down at boot becomes
    // ready on a later call instead of staying rejected.
    async ready() {
      await client.connect();
      await client.db(name).command({ ping: 1 });
    },
    close() {
      return client.close();
    },
  };
}

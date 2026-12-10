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

// Casts `_id` values in a query to ObjectId, recursing the same way monk did.
// Returns a new object rather than mutating the caller's query.
export function castIds(obj) {
  if (Array.isArray(obj)) return obj.map(castIds);
  if (obj instanceof ObjectId || obj instanceof Date || obj instanceof RegExp) return obj;
  if (!obj || typeof obj !== "object") return obj;

  const out = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === "_id" && value) {
      if (value.$in) out._id = { ...value, $in: value.$in.map(toObjectId) };
      else if (value.$nin) out._id = { ...value, $nin: value.$nin.map(toObjectId) };
      else if (value.$ne) out._id = { ...value, $ne: toObjectId(value.$ne) };
      else out._id = toObjectId(value);
    } else {
      out[key] = castIds(value);
    }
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
  const client = new MongoClient(uri);
  const collections = new Map();
  const connected = client.connect();
  // The caller awaits `ready()`; this just stops a failed connection from also
  // surfacing as an unhandled rejection.
  connected.catch(() => {});

  return {
    get(collectionName) {
      if (!collections.has(collectionName)) {
        collections.set(collectionName, new Collection(client.db(name).collection(collectionName)));
      }
      return collections.get(collectionName);
    },
    // Resolves once connected, rejects if the connection failed.
    async ready() {
      await connected;
      await client.db(name).command({ ping: 1 });
    },
    close() {
      return client.close();
    },
  };
}

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ObjectId } from "mongodb";
import { castIds } from "../src/db.js";

const HEX = "507f1f77bcf86cd799439011";

describe("castIds", () => {
  it("casts a string _id to ObjectId", () => {
    const out = castIds({ _id: HEX, name: "x" });
    assert.ok(out._id instanceof ObjectId);
    assert.equal(out._id.toHexString(), HEX);
    assert.equal(out.name, "x");
  });

  it("casts $in, $nin and $ne", () => {
    const out = castIds({ _id: { $in: [HEX] } });
    assert.ok(out._id.$in[0] instanceof ObjectId);
    assert.ok(castIds({ _id: { $nin: [HEX] } })._id.$nin[0] instanceof ObjectId);
    assert.ok(castIds({ _id: { $ne: HEX } })._id.$ne instanceof ObjectId);
  });

  it("casts every operator on _id, not just the first", () => {
    const out = castIds({ _id: { $in: [HEX], $nin: [HEX], $gt: HEX, $exists: true } });
    assert.ok(out._id.$in[0] instanceof ObjectId);
    assert.ok(out._id.$nin[0] instanceof ObjectId);
    assert.ok(out._id.$gt instanceof ObjectId);
    assert.equal(out._id.$exists, true);
  });

  it("casts _id inside $or and $and", () => {
    const out = castIds({ $or: [{ _id: HEX }, { $and: [{ _id: { $ne: HEX } }] }] });
    assert.ok(out.$or[0]._id instanceof ObjectId);
    assert.ok(out.$or[1].$and[0]._id.$ne instanceof ObjectId);
  });

  it("leaves existing ObjectIds and non-_id fields alone", () => {
    const id = new ObjectId(HEX);
    const out = castIds({ _id: id, userId: HEX });
    assert.equal(out._id, id);
    assert.equal(out.userId, HEX);
  });

  it("does not mutate the caller's query", () => {
    const query = { _id: { $in: [HEX] } };
    castIds(query);
    assert.equal(query._id.$in[0], HEX);
  });

  it("throws on a malformed _id", () => {
    assert.throws(() => castIds({ _id: "nope" }));
  });
});

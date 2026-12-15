import Cookies from "js-cookie";
import { describe, expect, test, vi } from "vitest";
import { client, COOKIE_NAME } from "./client";
import { getTokenExpiry, getUserIdFromToken, revokeSessions } from "./auth";

function makeToken(payload: object): string {
  const base64url = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header.${base64url}.signature`;
}

describe("getUserIdFromToken", () => {
  test("extracts the username from a base64url payload", () => {
    expect(getUserIdFromToken(makeToken({ username: "abc123" }))).toBe("abc123");
  });

  // A real JWT payload is base64url with the `=` padding stripped. atob follows
  // the WHATWG forgiving-base64 algorithm, which restores the padding itself, and
  // base64 of any byte string is only ever 0, 2, or 3 chars past a multiple of
  // four — never 1, the single length atob rejects. So every username length is
  // decodable. This sweep pins that, since the unpadded input looks like a
  // plausible place for someone to "helpfully" add padding logic later.
  test("decodes payloads of every length past a multiple of four", () => {
    for (let length = 1; length <= 40; length++) {
      const username = "a".repeat(length);
      expect(getUserIdFromToken(makeToken({ username }))).toBe(username);
    }
  });

  test("handles payloads containing base64url-specific characters", () => {
    // '?' and '~' in the JSON push the encoding into - and _ substitutions.
    const username = "user?name~with/chars+here";
    expect(getUserIdFromToken(makeToken({ username }))).toBe(username);
  });

  test("decodes a payload carrying extra claims alongside username", () => {
    const token = makeToken({ username: "someone", iat: 1770000000, exp: 1770086400 });
    expect(getUserIdFromToken(token)).toBe("someone");
  });
});

describe("getTokenExpiry", () => {
  test("converts the exp claim (seconds) into a Date (milliseconds)", () => {
    const token = makeToken({ username: "someone", exp: 1770086400 });
    expect(getTokenExpiry(token)).toEqual(new Date(1770086400 * 1000));
  });

  test("returns null when the payload has no exp claim", () => {
    expect(getTokenExpiry(makeToken({ username: "someone" }))).toBeNull();
  });

  test("returns null for a malformed exp claim rather than a bogus date", () => {
    expect(getTokenExpiry(makeToken({ username: "someone", exp: "tomorrow" }))).toBeNull();
  });
});

describe("revokeSessions", () => {
  // Logout clears the auth cookie right after firing this request, and the
  // client's interceptor reads that cookie asynchronously, so the token must
  // travel as an explicit header rather than rely on the cookie.
  test("sends the given token explicitly", async () => {
    const del = vi.spyOn(client, "delete").mockResolvedValue({ data: { success: true } });
    await revokeSessions("tok");
    expect(del).toHaveBeenCalledWith("/token/sessions", {
      headers: { "X-Access-Token": "tok" },
    });
    del.mockRestore();
  });

  // Through the real request interceptor, with the cookie already gone (as it is
  // after logout), the request must still carry the token.
  test("the token reaches the wire even after the auth cookie is cleared", async () => {
    Cookies.remove(COOKIE_NAME);
    let sent: unknown;
    const adapter = client.defaults.adapter;
    client.defaults.adapter = async (config) => {
      sent = config.headers.get("X-Access-Token");
      return { data: { success: true }, status: 200, statusText: "OK", headers: {}, config };
    };
    try {
      await revokeSessions("tok");
    } finally {
      client.defaults.adapter = adapter;
    }
    expect(sent).toBe("tok");
  });
});

import { describe, expect, test } from "vitest";
import { clientAddress } from "./http";
import type { IncomingMessage } from "node:http";

const req = (headers: Record<string, string>, remoteAddress = "10.0.0.2") =>
  ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;

// The rate limits count per address, so the address must be one a client
// cannot choose. CapRover's nginx sets X-Real-IP to the peer it saw and
// appends that peer to X-Forwarded-For; everything before it in that list is
// whatever the client sent.
describe("the client address", () => {
  test("behind the proxy it is X-Real-IP, whatever X-Forwarded-For claims", () => {
    expect(clientAddress(req({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "1.2.3.4, 203.0.113.7" }), true)).toBe("203.0.113.7");
  });

  test("without X-Real-IP it is the last X-Forwarded-For entry, the one the proxy added", () => {
    expect(clientAddress(req({ "x-forwarded-for": "1.2.3.4, 203.0.113.7" }), true)).toBe("203.0.113.7");
  });

  test("not behind a proxy, the headers are ignored", () => {
    expect(clientAddress(req({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "1.2.3.4" }), false)).toBe("10.0.0.2");
  });
});

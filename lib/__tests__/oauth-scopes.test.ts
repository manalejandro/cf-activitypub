import { describe, expect, it } from "vitest";
import { clampScope } from "@/lib/oauth-scopes";

describe("OAuth grants never widen explicit requests", () => {
  it("uses registered defaults only for omitted requests", () => {
    expect(clampScope(undefined, "read write", "read")).toBe("read write");
    expect(clampScope(undefined, undefined, "read")).toBe("read");
    expect(clampScope(undefined, "", "read")).toBeNull();
  });
  it("rejects malformed, empty and disjoint requests", () => {
    for (const value of ["", "  ", null, 42, [], "write"]) {
      expect(clampScope(value, "read", "read")).toBeNull();
    }
    expect(clampScope("read", "write", "read")).toBeNull();
  });
  it("intersects without widening or duplicating", () => {
    expect(clampScope("read read write admin", "read write", "read")).toBe("read write");
    expect(clampScope("admin", undefined, "read")).toBeNull();
  });
});

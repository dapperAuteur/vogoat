import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * plans/bugs/01: a day with no specimen must answer a real 404. The proxy rewrites unknown days
 * to a path no route matches (Next then serves its not-found page with status 404) and lets
 * known days through. The database is a fake; the archive lookup is the page's own.
 */

const lookup = vi.hoisted(() => ({ known: new Set<string>(), fail: false, calls: [] as string[] }));

vi.mock("@/db/client", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/archive", () => ({
  getArchiveDay: async (_db: unknown, date: string) => {
    lookup.calls.push(date);
    if (lookup.fail) throw new Error("database unavailable");
    return lookup.known.has(date) ? { dayKey: date } : null;
  },
}));

import { NO_SUCH_DAY_PATH, config, proxy } from "@/proxy";

function request(path: string): NextRequest {
  return new NextRequest(new URL(path, "http://localhost:3050"));
}

function rewriteTarget(response: Response): string | null {
  const header = response.headers.get("x-middleware-rewrite");
  return header ? new URL(header).pathname : null;
}

beforeEach(() => {
  lookup.known = new Set(["2026-09-21"]);
  lookup.fail = false;
  lookup.calls = [];
});

describe("day proxy", () => {
  it("only runs on /day/<date>", () => {
    expect(config.matcher).toBe("/day/:date");
  });

  it("lets a day with a specimen through to the page", async () => {
    const response = await proxy(request("/day/2026-09-21"));
    expect(rewriteTarget(response)).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(lookup.calls).toEqual(["2026-09-21"]);
  });

  it("sends a day with no specimen to the not-found path", async () => {
    const response = await proxy(request("/day/2026-09-02"));
    expect(rewriteTarget(response)).toBe(NO_SUCH_DAY_PATH);
  });

  it("sends a malformed date to the not-found path", async () => {
    expect(rewriteTarget(await proxy(request("/day/not-a-date")))).toBe(NO_SUCH_DAY_PATH);
    expect(rewriteTarget(await proxy(request("/day/%E0%A4%A")))).toBe(NO_SUCH_DAY_PATH);
  });

  it("passes through when the lookup fails, so the page decides as before", async () => {
    lookup.fail = true;
    const response = await proxy(request("/day/2026-09-02"));
    expect(rewriteTarget(response)).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("rewrites to a path no route can match (a private _folder)", () => {
    expect(NO_SUCH_DAY_PATH.split("/")[1].startsWith("_")).toBe(true);
  });
});

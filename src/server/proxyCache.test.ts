import type { APIContext } from "astro";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { GET as canDb } from "../pages/api/db/[...path]";
import { GET as canApi } from "../pages/api/v1/[...path]";

/**
 * 两条转发各自把什么带给上游、什么能进缓存。
 * 测试不放在 `src/pages/` 下：那里每个 `.ts` 都是路由。
 */

const realFetch = globalThis.fetch;
let calls: Array<{ url: URL; headers: Headers }> = [];

function stub(respond: () => Response): void {
  globalThis.fetch = (async (
    input: string | URL | Request,
    init: RequestInit = {},
  ) => {
    calls.push({
      url: new URL(String(input)),
      headers: new Headers(init.headers),
    });
    return respond();
  }) as typeof fetch;
}

function context(
  path: string,
  query = "",
  method = "GET",
  session = "member",
): APIContext {
  const url = new URL(`http://internal.test/${path}${query}`);
  return {
    request: new Request(url, {
      method,
      headers: { cookie: `can_session=${session}` },
    }),
    url,
    params: { path },
  } as unknown as APIContext;
}

beforeEach(() => {
  calls = [];
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("can-api proxy", () => {
  test("a shared answer is asked for without the cookie and stored without Set-Cookie", async () => {
    stub(() =>
      Response.json({ icao: "TAAA" }, { headers: { "set-cookie": "a=b" } }),
    );
    const first = await canApi(context("metar", "?icao=TAAA&x=1"));
    const second = await canApi(context("metar", "?x=2&icao=TAAA"));
    expect(calls).toHaveLength(1);
    expect(calls[0].headers.has("cookie")).toBe(false);
    expect(calls[0].url.search).toBe("?icao=TAAA");
    expect(await second.json()).toEqual({ icao: "TAAA" });
    expect(first.headers.getSetCookie()).toEqual([]);
    expect(second.headers.getSetCookie()).toEqual([]);
  });

  test("a failed shared answer is not stored", async () => {
    stub(() => new Response("busy", { status: 503 }));
    expect((await canApi(context("metar", "?icao=TAAB"))).status).toBe(503);
    stub(() => Response.json({ icao: "TAAB" }));
    expect((await canApi(context("metar", "?icao=TAAB"))).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  test("a member's own answer carries the cookie and is asked for every time", async () => {
    stub(() => Response.json({}));
    await canApi(context("pilot/data"));
    await canApi(context("pilot/data"));
    expect(calls).toHaveLength(2);
    expect(calls[1].headers.get("cookie")).toBe("can_session=member");
  });
});

describe("can-db proxy", () => {
  test("refuses unlisted paths and methods before forwarding", async () => {
    stub(() => Response.json({}));
    for (const path of [
      "aip/publications",
      "internal/navdata",
      "aip/airports/ZBAA/unlisted",
      "constructor",
    ]) {
      expect((await canDb(context(path))).status).toBe(404);
    }
    const write = await canDb(context("aip/airways", "", "POST"));
    expect(write.status).toBe(405);
    expect(write.headers.get("allow")).toBe("GET");
    expect(calls).toEqual([]);
  });

  test("a tiered answer stays in this browser, separately for each session", async () => {
    stub(() => Response.json([]));
    const response = await canDb(context("aip/airways", "?level=high"));
    expect(calls[0].url.pathname + calls[0].url.search).toBe(
      "/api/v1/aip/airways?level=high",
    );
    expect(calls[0].headers.get("cookie")).toBe("can_session=member");
    expect(response.headers.get("cache-control")).toBe("private, max-age=600");
    expect(response.headers.get("vary")).toBe("cookie");
  });

  test("another session is asked for separately and gets its own answer", async () => {
    stub(() => Response.json(["restricted"]));
    await canDb(context("aip/airways"));
    stub(() => Response.json(["open"]));
    const other = await canDb(context("aip/airways", "", "GET", "other"));
    expect(calls).toHaveLength(2);
    expect(calls[1].headers.get("cookie")).toBe("can_session=other");
    expect(await other.json()).toEqual(["open"]);
  });

  test("a refusal gets no cache header", async () => {
    stub(() => new Response("{}", { status: 403 }));
    const response = await canDb(context("aip/airways"));
    expect(response.status).toBe(403);
    expect(response.headers.has("cache-control")).toBe(false);
  });
});

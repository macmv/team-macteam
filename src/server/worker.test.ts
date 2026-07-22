import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./worker.ts";

function createEnv() {
  const fetch = vi.fn(() => Promise.resolve(Response.json({ state: null })));
  const get = vi.fn(() => ({ fetch }));
  const idFromName = vi.fn((name: string) => name as unknown as DurableObjectId);
  const env = {
    ASSETS: { fetch: () => Promise.resolve(new Response("client")) },
    BROWSER_SESSION: { idFromName, get },
  } as unknown as Env;
  return { env, fetch, get, idFromName };
}

describe("worker", () => {
  it("reports its health", async () => {
    const { env } = createEnv();
    const response = await worker.fetch(new Request("https://example.com/api/health"), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });

  it("delegates non-API requests to the client assets", async () => {
    const { env } = createEnv();
    const response = await worker.fetch(new Request("https://example.com/"), env);

    await expect(response.text()).resolves.toBe("client");
  });

  it("creates a browser session identity and routes it to its object", async () => {
    const { env, fetch, get, idFromName } = createEnv();
    const response = await worker.fetch(
      new Request("https://example.com/api/browser-session"),
      env,
    );

    const cookie = response.headers.get("Set-Cookie");
    expect(cookie).toMatch(
      /^__Host-team_browser=[0-9a-f-]{36}; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect(idFromName).toHaveBeenCalledWith(expect.stringMatching(/^v1:[0-9a-f-]{36}$/));
    expect(get).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("reuses an existing valid browser identity without resetting its cookie", async () => {
    const { env, idFromName } = createEnv();
    const browserId = "b67e5500-10b1-4af9-8420-1c5d2b42ab09";
    const response = await worker.fetch(
      new Request("https://example.com/api/browser-session", {
        headers: { Cookie: `other=x; __Host-team_browser=${browserId}` },
      }),
      env,
    );

    expect(idFromName).toHaveBeenCalledWith(`v1:${browserId}`);
    expect(response.headers.has("Set-Cookie")).toBe(false);
  });
});

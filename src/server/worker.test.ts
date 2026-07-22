import { describe, expect, it } from "vitest";
import worker from "./worker.ts";

const env = { ASSETS: { fetch: () => Promise.resolve(new Response("client")) } };

describe("worker", () => {
  it("reports its health", async () => {
    const response = await worker.fetch(new Request("https://example.com/api/health"), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "ok" });
  });

  it("delegates non-API requests to the client assets", async () => {
    const response = await worker.fetch(new Request("https://example.com/"), env);

    await expect(response.text()).resolves.toBe("client");
  });
});

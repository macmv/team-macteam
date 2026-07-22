const BROWSER_COOKIE = "__Host-team_browser";

export { WorkflowRunner } from "./workflow.ts";
import type { JsonValue, WorkflowRequest } from "./workflow.ts";

type AssetsBinding = { fetch(request: Request): Promise<Response> };
type BrowserSessionNamespace = DurableObjectNamespace;

export type Env = {
  readonly ASSETS: AssetsBinding;
  readonly BROWSER_SESSION: BrowserSessionNamespace;
  readonly WORKFLOW: Workflow<WorkflowRequest>;
};

function readCookie(request: Request, name: string): string | undefined {
  for (const item of (request.headers.get("Cookie") ?? "").split(";")) {
    const separator = item.indexOf("=");
    if (separator === -1 || item.slice(0, separator).trim() !== name) continue;
    const value = item.slice(separator + 1).trim();
    if (/^[0-9a-f-]{36}$/i.test(value)) return value;
  }
  return undefined;
}

function browserCookie(browserId: string): string {
  return `${BROWSER_COOKIE}=${browserId}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

async function startWorkflow(request: Request, env: Env): Promise<Response> {
  let payload: JsonValue;
  try {
    payload = await request.json<JsonValue>();
  } catch {
    return Response.json({ error: "Request body must be valid JSON" }, { status: 400 });
  }

  const existingBrowserId = readCookie(request, BROWSER_COOKIE);
  const browserSessionId = existingBrowserId ?? crypto.randomUUID();
  const instance = await env.WORKFLOW.create({
    id: crypto.randomUUID(),
    params: { browserSessionId, payload },
  });
  const headers = new Headers({ "Content-Type": "application/json" });
  if (existingBrowserId === undefined)
    headers.append("Set-Cookie", browserCookie(browserSessionId));

  return new Response(JSON.stringify({ instanceId: instance.id }), { status: 202, headers });
}

async function handleBrowserSession(request: Request, env: Env): Promise<Response> {
  const existingBrowserId = readCookie(request, BROWSER_COOKIE);
  const browserId = existingBrowserId ?? crypto.randomUUID();
  const id = env.BROWSER_SESSION.idFromName(`v1:${browserId}`);
  const response = await env.BROWSER_SESSION.get(id).fetch(request);

  if (existingBrowserId !== undefined) return response;

  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", browserCookie(browserId));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Store state isolated to one browser session. */
export class BrowserSession {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method === "GET") {
      return Response.json({ state: (await this.state.storage.get<unknown>("state")) ?? null });
    }

    if (request.method === "PUT") {
      const value: unknown = await request.json();
      await this.state.storage.put("state", value);
      return Response.json({ ok: true });
    }

    if (request.method === "DELETE") {
      await this.state.storage.deleteAll();
      return new Response(null, { status: 204 });
    }

    return new Response("Method not allowed", {
      status: 405,
      headers: { Allow: "GET, PUT, DELETE" },
    });
  }
}

/** Handle API requests and delegate all other routes to the Vite-built SPA. */
export default {
  fetch(request: Request, env: Env): Response | Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({ status: "ok" });
    }

    if (url.pathname === "/api/browser-session") {
      return handleBrowserSession(request, env);
    }

    if (url.pathname === "/api/workflows") {
      if (request.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
      }
      return startWorkflow(request, env);
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

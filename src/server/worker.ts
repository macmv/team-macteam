type Env = { readonly ASSETS: { fetch(request: Request): Promise<Response> } };

/** Handle API requests and delegate all other routes to the Vite-built SPA. */
export default {
  fetch(request: Request, env: Env): Response | Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({ status: "ok" });
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

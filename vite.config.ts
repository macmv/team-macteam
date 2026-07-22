import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Boot localhost without waiting for remote-binding OAuth. Deployments still
  // use the bindings declared in wrangler.jsonc, including Workers AI Gateway.
  plugins: [react(), cloudflare({ remoteBindings: false })],
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
});

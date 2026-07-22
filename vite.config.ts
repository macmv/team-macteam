import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Workers AI has no local implementation, so local workflow runs must proxy
  // the AI binding to Cloudflare (including connector and decider nodes).
  plugins: [react(), cloudflare({ remoteBindings: true })],
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
});

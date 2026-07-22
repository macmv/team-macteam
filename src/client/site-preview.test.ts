import { describe, expect, it } from "vitest";
import type { SiteOutput } from "../shared/workflow-schema.ts";
import { renderSitePreview } from "./site-preview.ts";

const site: SiteOutput = {
  type: "site",
  projectName: "status-page",
  runtime: "sandbox",
  database: "durable-object",
  bindings: [],
  files: [
    {
      path: "index.html",
      content:
        '<html><head><link rel="stylesheet" href="/styles.css"></head><body><main></main><script type="module" src="/src/main.ts"></script></body></html>',
    },
    { path: "styles.css", content: "main { color: red; }" },
    { path: "src/main.ts", content: "document.querySelector('main').textContent = 'Online';" },
  ],
};

describe("site preview", () => {
  it("inlines generated styles and scripts into the site document", () => {
    const preview = renderSitePreview(site);

    expect(preview).toContain("<style>main { color: red; }</style>");
    expect(preview).toContain("document.querySelector('main').textContent = 'Online';");
    expect(preview).not.toContain('src="/src/main.ts"');
    expect(preview).not.toContain('href="/styles.css"');
  });
});

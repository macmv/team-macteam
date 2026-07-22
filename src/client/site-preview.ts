import type { SiteOutput } from "../shared/workflow-schema.ts";

function escapeClosingScript(source: string): string {
  return source.replaceAll("</script", "<\\/script");
}

/** Build an isolated browser document from a generated site's source files. */
export function renderSitePreview(site: SiteOutput): string {
  const index = site.files.find(({ path }) => path === "index.html")?.content;
  const html = index ?? "<!doctype html><html><head></head><body></body></html>";
  const withoutLocalAssets = html
    .replaceAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/giu, "")
    .replaceAll(/<script\b[^>]*\bsrc=["'][^"']+["'][^>]*>\s*<\/script>/giu, "");
  const styles = site.files
    .filter(({ path }) => path.endsWith(".css"))
    .map(({ content }) => content)
    .join("\n");
  const scripts = site.files
    .filter(({ path }) => path.endsWith(".js") || path.endsWith(".ts"))
    .map(({ content }) => escapeClosingScript(content))
    .join("\n");
  const head = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">${styles === "" ? "" : `<style>${styles}</style>`}`;
  const body = scripts === "" ? "" : `<script type="module">${scripts}</script>`;

  return withoutLocalAssets.includes("</head>")
    ? withoutLocalAssets.replace("</head>", `${head}</head>`).replace("</body>", `${body}</body>`)
    : `${head}${withoutLocalAssets}${body}`;
}

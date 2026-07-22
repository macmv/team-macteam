/** Instructions supplied to connectors that produce a generated site. */
export const SITE_AUTHORING_PROMPT = `You are creating or updating a Cloudflare Site output.

Return a complete SiteOutput JSON object, not Markdown or prose. Preserve the supplied projectName, runtime, database, and bindings unless the user explicitly asks to change them.

The files field is the complete source tree stored in the site's Cloudflare Artifacts Git repository. Every file must have a repository-relative path and its complete textual content. Include all files needed to run the site; never return patches, diffs, truncated content, placeholders, or binary data.

Use index.html as the browser entry point. Put styling in one or more .css files and browser logic in .ts files. Reference CSS and TypeScript entry points from index.html. Use standards-based browser APIs and make the result responsive and accessible. Do not load executable code from third-party CDNs.

When updating an existing site, treat its current files as authoritative. Keep unrelated files and behavior intact, modify only what the request requires, and return the entire resulting files array.

The runtime is either sandbox or container. The database is either durable-object or d1. For durable-object, design persistence around one strongly consistent SQLite-backed object per site. For d1, use ordinary SQL suitable for D1. Access data only through declared bindings; never embed credentials or secrets in source files.

The response must satisfy this shape exactly:
{"type":"site","projectName":string,"files":[{"path":string,"content":string}],"runtime":"sandbox"|"container","database":"durable-object"|"d1","bindings":[{"name":string,"sourceNodeId":string}]}`;

// Cloudflare Zero Trust (Access) JWT verification.
//
// Access sits in front of protected paths at the edge and, once a visitor has
// authenticated, forwards the request to the Worker with a signed JSON Web
// Token in the `Cf-Access-Jwt-Assertion` header (and the `CF_Authorization`
// cookie for browser navigations). Verifying that token inside the Worker is
// defense-in-depth: it guarantees a request genuinely passed through the team's
// Access application before it can reach an admin-only route.

/** Configuration required to verify Access tokens for one Access application. */
export type AccessConfig = {
  /** Normalized team auth origin, e.g. `https://team.cloudflareaccess.com`. */
  readonly teamDomain: string;
  /** The Access application audience (AUD) tag. */
  readonly aud: string;
};

/** The authenticated identity extracted from a verified Access token. */
export type AccessIdentity = { readonly email: string; readonly subject: string };

type AccessEnv = { readonly ACCESS_TEAM_DOMAIN?: string; readonly ACCESS_AUD?: string };

/** Accept a team name, hostname, or full URL and return the canonical origin. */
function normalizeTeamDomain(value: string): string {
  const trimmed = value.trim().replace(/\/+$/u, "");
  if (trimmed === "") return trimmed;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (trimmed.includes(".")) return `https://${trimmed}`;
  return `https://${trimmed}.cloudflareaccess.com`;
}

/**
 * Read the Access configuration from the environment. Returns `undefined` when
 * Access is not configured so callers can fall back to open access in local
 * development instead of locking themselves out.
 */
export function accessConfig(env: AccessEnv): AccessConfig | undefined {
  const teamDomain = env.ACCESS_TEAM_DOMAIN;
  const aud = env.ACCESS_AUD;
  if (teamDomain === undefined || teamDomain === "" || aud === undefined || aud === "") {
    return undefined;
  }
  return { teamDomain: normalizeTeamDomain(teamDomain), aud };
}

function base64urlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.codePointAt(index)!;
  return bytes;
}

function base64urlToJson(value: string): unknown {
  return JSON.parse(new TextDecoder().decode(base64urlToBytes(value)));
}

type CachedKeys = {
  readonly keys: ReadonlyArray<JsonWebKey & { kid?: string }>;
  readonly expiresAt: number;
};
const certCache = new Map<string, CachedKeys>();
const CERT_CACHE_TTL_MS = 10 * 60 * 1000;

/** Clear the cached Access signing keys. Intended for tests. */
export function clearAccessCertCache(): void {
  certCache.clear();
}

async function fetchSigningKeys(
  teamDomain: string,
): Promise<ReadonlyArray<JsonWebKey & { kid?: string }>> {
  const cached = certCache.get(teamDomain);
  if (cached !== undefined && cached.expiresAt > Date.now()) return cached.keys;
  const response = await fetch(`${teamDomain}/cdn-cgi/access/certs`);
  if (!response.ok) throw new Error(`Access certs request failed with HTTP ${response.status}`);
  const body = (await response.json()) as { keys?: ReadonlyArray<JsonWebKey & { kid?: string }> };
  const keys = body.keys ?? [];
  certCache.set(teamDomain, { keys, expiresAt: Date.now() + CERT_CACHE_TTL_MS });
  return keys;
}

/**
 * Verify an Access JWT and return the authenticated identity, or `undefined`
 * when the token is missing, malformed, unsigned by the team, addressed to a
 * different application, or expired.
 */
export async function verifyAccessJwt(
  token: string,
  config: AccessConfig,
): Promise<AccessIdentity | undefined> {
  try {
    const [encodedHeader, encodedPayload, encodedSignature] = token.split(".");
    if (
      encodedHeader === undefined ||
      encodedPayload === undefined ||
      encodedSignature === undefined
    ) {
      return undefined;
    }

    const header = base64urlToJson(encodedHeader) as { alg?: string; kid?: string };
    if (header.alg !== "RS256" || header.kid === undefined) return undefined;

    const keys = await fetchSigningKeys(config.teamDomain);
    const jwk = keys.find((key) => key.kid === header.kid);
    if (jwk === undefined) return undefined;

    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signed = new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`);
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64urlToBytes(encodedSignature),
      signed,
    );
    if (!valid) return undefined;

    const payload = base64urlToJson(encodedPayload) as {
      aud?: string | ReadonlyArray<string>;
      exp?: number;
      iss?: string;
      email?: string;
      sub?: string;
    };
    const audienceMatches = Array.isArray(payload.aud)
      ? payload.aud.includes(config.aud)
      : payload.aud === config.aud;
    if (!audienceMatches) return undefined;
    if (typeof payload.exp === "number" && payload.exp * 1000 <= Date.now()) return undefined;
    if (typeof payload.iss === "string" && payload.iss !== config.teamDomain) return undefined;

    return { email: payload.email ?? "", subject: payload.sub ?? "" };
  } catch {
    return undefined;
  }
}

import { afterEach, describe, expect, it, vi } from "vitest";
import { accessConfig, clearAccessCertCache, verifyAccessJwt } from "./access.ts";

const TEAM_DOMAIN = "https://team.cloudflareaccess.com";
const AUD = "test-application-audience";

function bytesToBase64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCodePoint(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function stringToBase64url(value: string): string {
  return bytesToBase64url(new TextEncoder().encode(value));
}

async function createSigningKey() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const kid = "test-key-1";
  return { privateKey: pair.privateKey, publicJwk: { ...publicJwk, kid, alg: "RS256" }, kid };
}

async function signJwt(
  privateKey: CryptoKey,
  kid: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const header = stringToBase64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const body = stringToBase64url(JSON.stringify(payload));
  const data = new TextEncoder().encode(`${header}.${body}`);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, data));
  return `${header}.${body}.${bytesToBase64url(signature)}`;
}

function mockCerts(keys: ReadonlyArray<unknown>): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string) => {
      if (String(input).endsWith("/cdn-cgi/access/certs"))
        return Promise.resolve(Response.json({ keys }));
      return Promise.reject(new Error(`unexpected fetch ${String(input)}`));
    }),
  );
}

function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    aud: AUD,
    iss: TEAM_DOMAIN,
    exp: Math.floor(Date.now() / 1000) + 3600,
    email: "person@example.com",
    sub: "subject-123",
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  clearAccessCertCache();
});

describe("accessConfig", () => {
  it("returns undefined when unconfigured", () => {
    expect(accessConfig({})).toBeUndefined();
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com" })).toBeUndefined();
    expect(accessConfig({ ACCESS_AUD: AUD })).toBeUndefined();
  });

  it("normalizes a bare team name into an https origin", () => {
    expect(accessConfig({ ACCESS_TEAM_DOMAIN: "team", ACCESS_AUD: AUD })).toEqual({
      teamDomain: "https://team.cloudflareaccess.com",
      aud: AUD,
    });
  });

  it("accepts a hostname or full URL", () => {
    expect(
      accessConfig({ ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: AUD }),
    ).toEqual({ teamDomain: TEAM_DOMAIN, aud: AUD });
    expect(
      accessConfig({ ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com/", ACCESS_AUD: AUD }),
    ).toEqual({ teamDomain: TEAM_DOMAIN, aud: AUD });
  });
});

describe("verifyAccessJwt", () => {
  it("verifies a well-formed token and returns the identity", async () => {
    const { privateKey, publicJwk, kid } = await createSigningKey();
    mockCerts([publicJwk]);
    const token = await signJwt(privateKey, kid, validPayload());

    await expect(verifyAccessJwt(token, { teamDomain: TEAM_DOMAIN, aud: AUD })).resolves.toEqual({
      email: "person@example.com",
      subject: "subject-123",
    });
  });

  it("rejects a token addressed to a different application", async () => {
    const { privateKey, publicJwk, kid } = await createSigningKey();
    mockCerts([publicJwk]);
    const token = await signJwt(privateKey, kid, validPayload({ aud: "someone-else" }));

    await expect(
      verifyAccessJwt(token, { teamDomain: TEAM_DOMAIN, aud: AUD }),
    ).resolves.toBeUndefined();
  });

  it("rejects an expired token", async () => {
    const { privateKey, publicJwk, kid } = await createSigningKey();
    mockCerts([publicJwk]);
    const token = await signJwt(
      privateKey,
      kid,
      validPayload({ exp: Math.floor(Date.now() / 1000) - 10 }),
    );

    await expect(
      verifyAccessJwt(token, { teamDomain: TEAM_DOMAIN, aud: AUD }),
    ).resolves.toBeUndefined();
  });

  it("rejects a token whose signature does not match the published key", async () => {
    const signer = await createSigningKey();
    const attacker = await createSigningKey();
    // Publish the honest key but sign with a different private key under the same kid.
    mockCerts([signer.publicJwk]);
    const token = await signJwt(attacker.privateKey, signer.kid, validPayload());

    await expect(
      verifyAccessJwt(token, { teamDomain: TEAM_DOMAIN, aud: AUD }),
    ).resolves.toBeUndefined();
  });

  it("rejects a token with an unknown key id", async () => {
    const { privateKey, publicJwk, kid } = await createSigningKey();
    mockCerts([{ ...publicJwk, kid: "different-kid" }]);
    const token = await signJwt(privateKey, kid, validPayload());

    await expect(
      verifyAccessJwt(token, { teamDomain: TEAM_DOMAIN, aud: AUD }),
    ).resolves.toBeUndefined();
  });

  it("rejects a malformed token without fetching keys", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("should not be called")));
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      verifyAccessJwt("not-a-jwt", { teamDomain: TEAM_DOMAIN, aud: AUD }),
    ).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// oxlint-disable-next-line effecttsgo/node-builtin-import -- Asymmetric JWK verification (RS256/ES256) uses Node's OpenSSL crypto directly.
import * as NodeCrypto from "node:crypto";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

const SUPPORTED_ALGORITHMS = {
  RS256: { digest: "sha256", isEcdsa: false },
  RS384: { digest: "sha384", isEcdsa: false },
  RS512: { digest: "sha512", isEcdsa: false },
  ES256: { digest: "sha256", isEcdsa: true },
  ES384: { digest: "sha384", isEcdsa: true },
  ES512: { digest: "sha512", isEcdsa: true },
} as const;

type SupportedAlg = keyof typeof SUPPORTED_ALGORITHMS;

const JWKS_TTL_MS = 60 * 60 * 1000;
const JWKS_REFRESH_COOLDOWN_MS = 60 * 1000;
const CLOCK_SKEW_SECONDS = 30;

export interface CloudflareAccessConfig {
  readonly teamOrigin: string;
  readonly certsUrl: string;
  readonly audiences: ReadonlySet<string>;
  readonly allowedEmails: ReadonlySet<string>;
}

export interface CloudflareAccessIdentity {
  readonly subject: string;
  readonly email?: string;
  readonly sub?: string;
  readonly expiresAtMs: number;
}

export type CloudflareAccessVerificationResult =
  | { readonly ok: true; readonly identity: CloudflareAccessIdentity }
  | { readonly ok: false; readonly reason: string };

export interface CloudflareAccessVerifier {
  readonly config: CloudflareAccessConfig;
  readonly verifyToken: (
    token: string,
    nowMs: number,
  ) => Promise<CloudflareAccessVerificationResult>;
}

export interface CloudflareAccessVerifierOptions {
  readonly fetchJwks?: (certsUrl: string) => Promise<ReadonlyArray<NodeCrypto.JsonWebKey>>;
}

function normalizeTeamOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (trimmed.includes("://")) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" || !parsed.hostname) return null;
      return parsed.origin;
    } catch {
      return null;
    }
  }
  const host = trimmed.includes(".") ? trimmed : `${trimmed}.cloudflareaccess.com`;
  try {
    const parsed = new URL(`https://${host}`);
    if (!parsed.hostname) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseCsvSet(raw: string | undefined, lowercase = false): ReadonlySet<string> {
  if (!raw) return new Set();
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => (lowercase ? entry.toLowerCase() : entry));
  return new Set(entries);
}

/**
 * Opt-in Cloudflare Zero Trust Access configuration from environment variables:
 * - `J3_CF_ACCESS_TEAM`: team slug (`myteam`) or full origin (`https://myteam.cloudflareaccess.com`)
 * - `J3_CF_ACCESS_AUD`: comma-separated Application Audience (AUD) tag(s)
 * - `J3_CF_ACCESS_EMAILS`: optional comma-separated allowlist of user emails
 */
export function resolveCloudflareAccessConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CloudflareAccessConfig | null {
  const teamRaw = env.J3_CF_ACCESS_TEAM;
  const audRaw = env.J3_CF_ACCESS_AUD;
  if (!teamRaw || !audRaw) return null;

  const teamOrigin = normalizeTeamOrigin(teamRaw);
  const audiences = parseCsvSet(audRaw, false);
  if (!teamOrigin || audiences.size === 0) return null;

  const allowedEmails = parseCsvSet(env.J3_CF_ACCESS_EMAILS, true);
  return {
    teamOrigin,
    certsUrl: `${teamOrigin}/cdn-cgi/access/certs`,
    audiences,
    allowedEmails,
  };
}

export function extractCloudflareAccessToken(
  request: HttpServerRequest.HttpServerRequest,
): string | null {
  const headerToken = request.headers["cf-access-jwt-assertion"];
  if (typeof headerToken === "string") {
    const trimmed = headerToken.trim();
    if (trimmed.length > 0) return trimmed;
  }
  const cookieToken = request.cookies.CF_Authorization;
  if (typeof cookieToken === "string") {
    const trimmed = cookieToken.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const text = Buffer.from(segment, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function isSupportedAlg(value: unknown): value is SupportedAlg {
  return typeof value === "string" && Object.hasOwn(SUPPORTED_ALGORITHMS, value);
}

function normalizeIssuer(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}

function matchesAudience(claim: unknown, allowed: ReadonlySet<string>): boolean {
  if (typeof claim === "string") return allowed.has(claim);
  if (Array.isArray(claim)) {
    return claim.some((entry) => typeof entry === "string" && allowed.has(entry));
  }
  return false;
}

async function defaultFetchJwks(certsUrl: string): Promise<ReadonlyArray<NodeCrypto.JsonWebKey>> {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Standalone verifier fetches Cloudflare JWKS without requiring HttpClient in EnvironmentAuth.layer.
  const response = await fetch(certsUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(`Cloudflare Access certs fetch failed with HTTP ${response.status}.`);
  }
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || !Array.isArray((body as { keys?: unknown }).keys)) {
    throw new Error("Cloudflare Access certs payload is missing a keys array.");
  }
  return (body as { keys: ReadonlyArray<NodeCrypto.JsonWebKey> }).keys;
}

export function createCloudflareAccessVerifier(
  config: CloudflareAccessConfig,
  options?: CloudflareAccessVerifierOptions,
): CloudflareAccessVerifier {
  const fetchJwks = options?.fetchJwks ?? defaultFetchJwks;

  let cachedKeys = new Map<string, NodeCrypto.KeyObject>();
  let fetchedAtMs = 0;
  let inFlight: Promise<Map<string, NodeCrypto.KeyObject>> | null = null;

  const loadKeys = async (
    nowMs: number,
    forceRefresh: boolean,
  ): Promise<Map<string, NodeCrypto.KeyObject>> => {
    const cacheValid = cachedKeys.size > 0 && nowMs - fetchedAtMs < JWKS_TTL_MS;
    if (!forceRefresh && cacheValid) {
      return cachedKeys;
    }
    if (forceRefresh && fetchedAtMs > 0 && nowMs - fetchedAtMs < JWKS_REFRESH_COOLDOWN_MS) {
      return cachedKeys;
    }
    if (inFlight) {
      return inFlight;
    }
    inFlight = (async () => {
      try {
        const jwks = await fetchJwks(config.certsUrl);
        const next = new Map<string, NodeCrypto.KeyObject>();
        for (const jwk of jwks) {
          const kid = typeof jwk.kid === "string" ? jwk.kid.trim() : "";
          if (!kid) continue;
          try {
            next.set(kid, NodeCrypto.createPublicKey({ key: jwk, format: "jwk" }));
          } catch {
            // Skip malformed or unsupported key entries rather than failing the whole JWKS set.
          }
        }
        if (next.size > 0) {
          cachedKeys = next;
          fetchedAtMs = nowMs;
        }
        return cachedKeys;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };

  const verifyToken = async (
    token: string,
    nowMs: number,
  ): Promise<CloudflareAccessVerificationResult> => {
    const parts = token.split(".");
    if (parts.length !== 3) {
      return { ok: false, reason: "Malformed Cloudflare Access JWT." };
    }
    const [headerB64, payloadB64, signatureB64] = parts;
    if (!headerB64 || !payloadB64 || !signatureB64) {
      return { ok: false, reason: "Malformed Cloudflare Access JWT." };
    }

    const header = decodeBase64UrlJson(headerB64);
    if (!header || !isSupportedAlg(header.alg)) {
      return { ok: false, reason: "Unsupported Cloudflare Access JWT algorithm." };
    }
    const kid = typeof header.kid === "string" ? header.kid.trim() : "";
    if (!kid) {
      return { ok: false, reason: "Cloudflare Access JWT is missing kid." };
    }

    const payload = decodeBase64UrlJson(payloadB64);
    if (!payload) {
      return { ok: false, reason: "Invalid Cloudflare Access JWT payload." };
    }

    const issuer = normalizeIssuer(payload.iss);
    if (issuer !== config.teamOrigin) {
      return { ok: false, reason: "Cloudflare Access JWT issuer mismatch." };
    }
    if (!matchesAudience(payload.aud, config.audiences)) {
      return { ok: false, reason: "Cloudflare Access JWT audience mismatch." };
    }

    const exp = payload.exp;
    if (typeof exp !== "number" || !Number.isFinite(exp)) {
      return { ok: false, reason: "Cloudflare Access JWT is missing exp." };
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (nowSec >= exp + CLOCK_SKEW_SECONDS) {
      return { ok: false, reason: "Cloudflare Access JWT expired." };
    }

    const nbf = payload.nbf;
    if (nbf !== undefined) {
      if (typeof nbf !== "number" || !Number.isFinite(nbf) || nowSec + CLOCK_SKEW_SECONDS < nbf) {
        return { ok: false, reason: "Cloudflare Access JWT is not yet valid." };
      }
    }

    const email =
      typeof payload.email === "string" && payload.email.trim().length > 0
        ? payload.email.trim().toLowerCase()
        : undefined;
    const sub =
      typeof payload.sub === "string" && payload.sub.trim().length > 0
        ? payload.sub.trim()
        : undefined;

    if (config.allowedEmails.size > 0 && (!email || !config.allowedEmails.has(email))) {
      return { ok: false, reason: "Cloudflare Access email is not in J3_CF_ACCESS_EMAILS." };
    }

    const identityKey = email ?? sub;
    if (!identityKey) {
      return { ok: false, reason: "Cloudflare Access JWT is missing email and sub." };
    }

    let keys: Map<string, NodeCrypto.KeyObject>;
    try {
      keys = await loadKeys(nowMs, false);
      if (!keys.has(kid)) {
        keys = await loadKeys(nowMs, true);
      }
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error ? error.message : "Failed to fetch Cloudflare Access keys.",
      };
    }

    const publicKey = keys.get(kid);
    if (!publicKey) {
      return { ok: false, reason: `Unknown Cloudflare Access signing key (${kid}).` };
    }

    const algSpec = SUPPORTED_ALGORITHMS[header.alg];
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
    const signature = Buffer.from(signatureB64, "base64url");

    let valid = false;
    try {
      valid = algSpec.isEcdsa
        ? NodeCrypto.verify(
            algSpec.digest,
            signingInput,
            { key: publicKey, dsaEncoding: "ieee-p1363" },
            signature,
          )
        : NodeCrypto.verify(algSpec.digest, signingInput, publicKey, signature);
    } catch {
      valid = false;
    }

    if (!valid) {
      return { ok: false, reason: "Invalid Cloudflare Access JWT signature." };
    }

    return {
      ok: true,
      identity: {
        subject: `cf-access:${identityKey}`,
        ...(email ? { email } : {}),
        ...(sub ? { sub } : {}),
        expiresAtMs: exp * 1000,
      },
    };
  };

  return {
    config,
    verifyToken,
  };
}

export function createCloudflareAccessVerifierFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options?: CloudflareAccessVerifierOptions,
): CloudflareAccessVerifier | null {
  const config = resolveCloudflareAccessConfig(env);
  return config ? createCloudflareAccessVerifier(config, options) : null;
}

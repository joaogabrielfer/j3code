// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test generates ephemeral RSA/ECDSA keypairs to sign Cloudflare Access JWTs offline.
import * as NodeCrypto from "node:crypto";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthAdministrativeClientScopes, authScopeResponse } from "@t3tools/contracts";
import { expect, it, vi } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  createCloudflareAccessVerifier,
  extractCloudflareAccessToken,
  resolveCloudflareAccessConfig,
} from "./CloudflareAccessAuth.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

function signTestJwt(input: {
  readonly alg: "RS256" | "ES256";
  readonly kid: string;
  readonly privateKey: NodeCrypto.KeyObject;
  readonly payload: Record<string, unknown>;
}): string {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: input.alg, typ: "JWT", kid: input.kid }),
    "utf8",
  ).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(input.payload), "utf8").toString("base64url");
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
  const sig =
    input.alg === "ES256"
      ? NodeCrypto.sign("sha256", signingInput, {
          key: input.privateKey,
          dsaEncoding: "ieee-p1363",
        })
      : NodeCrypto.sign("sha256", signingInput, input.privateKey);
  return `${headerB64}.${payloadB64}.${sig.toString("base64url")}`;
}

function makeRsaTestKey(kid: string) {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" };
  return { kid, publicKey, privateKey, jwk };
}

function makeEcTestKey(kid: string) {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "ES256" };
  return { kid, publicKey, privateKey, jwk };
}

const makeRequest = (input: {
  readonly headers?: Record<string, string>;
  readonly cookies?: Record<string, string>;
  readonly url?: string;
}): HttpServerRequest.HttpServerRequest =>
  ({
    url: input.url ?? "/api/auth/session",
    originalUrl: input.url ?? "/api/auth/session",
    headers: input.headers ?? {},
    cookies: input.cookies ?? {},
  }) as unknown as HttpServerRequest.HttpServerRequest;

const layerEnvironmentAuth = () =>
  EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "j3-cf-auth-test-" })),
  );

it("resolveCloudflareAccessConfig returns null when unconfigured or invalid", () => {
  expect(resolveCloudflareAccessConfig({})).toBeNull();
  expect(resolveCloudflareAccessConfig({ J3_CF_ACCESS_TEAM: "joao" })).toBeNull();
  expect(resolveCloudflareAccessConfig({ J3_CF_ACCESS_AUD: "aud-1" })).toBeNull();
  expect(
    resolveCloudflareAccessConfig({
      J3_CF_ACCESS_TEAM: "http://insecure.cloudflareaccess.com",
      J3_CF_ACCESS_AUD: "aud-1",
    }),
  ).toBeNull();

  const fromSlug = resolveCloudflareAccessConfig({
    J3_CF_ACCESS_TEAM: "joaogabrielfer",
    J3_CF_ACCESS_AUD: "aud-1, aud-2",
    J3_CF_ACCESS_EMAILS: "Me@Example.com, other@example.com",
  });
  expect(fromSlug).not.toBeNull();
  expect(fromSlug?.teamOrigin).toBe("https://joaogabrielfer.cloudflareaccess.com");
  expect(fromSlug?.certsUrl).toBe(
    "https://joaogabrielfer.cloudflareaccess.com/cdn-cgi/access/certs",
  );
  expect([...(fromSlug?.audiences ?? [])]).toEqual(["aud-1", "aud-2"]);
  expect([...(fromSlug?.allowedEmails ?? [])]).toEqual(["me@example.com", "other@example.com"]);
});

it("extractCloudflareAccessToken prefers cf-access-jwt-assertion header over CF_Authorization cookie", () => {
  expect(
    extractCloudflareAccessToken(
      makeRequest({
        headers: { "cf-access-jwt-assertion": "header.jwt.token" },
        cookies: { CF_Authorization: "cookie.jwt.token" },
      }),
    ),
  ).toBe("header.jwt.token");

  expect(
    extractCloudflareAccessToken(
      makeRequest({
        cookies: { CF_Authorization: "cookie.jwt.token" },
      }),
    ),
  ).toBe("cookie.jwt.token");

  expect(extractCloudflareAccessToken(makeRequest({}))).toBeNull();
});

it("verifies RS256 and ES256 Cloudflare Access JWTs and rejects forged or mismatched claims", async () => {
  const rsaKey = makeRsaTestKey("rsa-kid-1");
  const ecKey = makeEcTestKey("ec-kid-1");
  const rotatedKey = makeRsaTestKey("rsa-kid-2");
  let activeJwks: ReadonlyArray<NodeCrypto.JsonWebKey> = [rsaKey.jwk, ecKey.jwk];

  const config = resolveCloudflareAccessConfig({
    J3_CF_ACCESS_TEAM: "joaogabrielfer",
    J3_CF_ACCESS_AUD: "aud-j3-prod",
    J3_CF_ACCESS_EMAILS: "owner@joaogabrielfer.com.br",
  });
  if (!config) throw new Error("Expected valid config");

  const verifier = createCloudflareAccessVerifier(config, {
    fetchJwks: async () => activeJwks,
  });

  const nowMs = 1_750_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);

  const validRsa = signTestJwt({
    alg: "RS256",
    kid: rsaKey.kid,
    privateKey: rsaKey.privateKey,
    payload: {
      iss: "https://joaogabrielfer.cloudflareaccess.com",
      aud: ["aud-j3-prod"],
      email: "Owner@Joaogabrielfer.com.br",
      sub: "user-123",
      iat: nowSec - 10,
      exp: nowSec + 3600,
    },
  });
  const rsaResult = await verifier.verifyToken(validRsa, nowMs);
  expect(rsaResult).toEqual({
    ok: true,
    identity: {
      subject: "cf-access:owner@joaogabrielfer.com.br",
      email: "owner@joaogabrielfer.com.br",
      sub: "user-123",
      expiresAtMs: (nowSec + 3600) * 1000,
    },
  });

  const validEc = signTestJwt({
    alg: "ES256",
    kid: ecKey.kid,
    privateKey: ecKey.privateKey,
    payload: {
      iss: "https://joaogabrielfer.cloudflareaccess.com",
      aud: "aud-j3-prod",
      email: "owner@joaogabrielfer.com.br",
      exp: nowSec + 3600,
    },
  });
  expect((await verifier.verifyToken(validEc, nowMs)).ok).toBe(true);

  const wrongAud = signTestJwt({
    alg: "RS256",
    kid: rsaKey.kid,
    privateKey: rsaKey.privateKey,
    payload: {
      iss: "https://joaogabrielfer.cloudflareaccess.com",
      aud: ["other-aud"],
      email: "owner@joaogabrielfer.com.br",
      exp: nowSec + 3600,
    },
  });
  expect((await verifier.verifyToken(wrongAud, nowMs)).ok).toBe(false);

  const expired = signTestJwt({
    alg: "RS256",
    kid: rsaKey.kid,
    privateKey: rsaKey.privateKey,
    payload: {
      iss: "https://joaogabrielfer.cloudflareaccess.com",
      aud: ["aud-j3-prod"],
      email: "owner@joaogabrielfer.com.br",
      exp: nowSec - 120,
    },
  });
  expect((await verifier.verifyToken(expired, nowMs)).ok).toBe(false);

  const disallowedEmail = signTestJwt({
    alg: "RS256",
    kid: rsaKey.kid,
    privateKey: rsaKey.privateKey,
    payload: {
      iss: "https://joaogabrielfer.cloudflareaccess.com",
      aud: ["aud-j3-prod"],
      email: "stranger@example.com",
      exp: nowSec + 3600,
    },
  });
  expect((await verifier.verifyToken(disallowedEmail, nowMs)).ok).toBe(false);

  const tamperedParts = validRsa.split(".");
  const tamperedPayload = Buffer.from(
    JSON.stringify({
      iss: "https://joaogabrielfer.cloudflareaccess.com",
      aud: ["aud-j3-prod"],
      email: "owner@joaogabrielfer.com.br",
      sub: "attacker",
      exp: nowSec + 3600,
    }),
    "utf8",
  ).toString("base64url");
  const tampered = `${tamperedParts[0]}.${tamperedPayload}.${tamperedParts[2]}`;
  expect((await verifier.verifyToken(tampered, nowMs)).ok).toBe(false);

  const noneAlg = `${Buffer.from(JSON.stringify({ alg: "none", kid: rsaKey.kid })).toString("base64url")}.${tamperedPayload}.sig`;
  expect((await verifier.verifyToken(noneAlg, nowMs)).ok).toBe(false);

  // Key rotation refresh after cooldown succeeds cleanly.
  activeJwks = [rsaKey.jwk, rotatedKey.jwk];
  const rotatedJwt = signTestJwt({
    alg: "RS256",
    kid: rotatedKey.kid,
    privateKey: rotatedKey.privateKey,
    payload: {
      iss: "https://joaogabrielfer.cloudflareaccess.com",
      aud: ["aud-j3-prod"],
      email: "owner@joaogabrielfer.com.br",
      exp: nowSec + 7200,
    },
  });
  expect((await verifier.verifyToken(rotatedJwt, nowMs + 120_000)).ok).toBe(true);
});

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "EnvironmentAuth Cloudflare Access integration",
  (it) => {
    it.effect(
      "authenticates session state, HTTP requests, and WebSocket tickets with a valid CF Access JWT",
      () =>
        Effect.gen(function* () {
          const rsaKey = makeRsaTestKey("integration-kid");
          const prevFetch = globalThis.fetch;

          vi.stubEnv("J3_CF_ACCESS_TEAM", "joaogabrielfer");
          vi.stubEnv("J3_CF_ACCESS_AUD", "aud-j3-integration");
          vi.stubEnv("J3_CF_ACCESS_EMAILS", "owner@joaogabrielfer.com.br");
          globalThis.fetch = (async (input: string | URL | Request) => {
            const url =
              typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.toString()
                  : input.url;
            if (url === "https://joaogabrielfer.cloudflareaccess.com/cdn-cgi/access/certs") {
              return new Response(JSON.stringify({ keys: [rsaKey.jwk] }), {
                status: 200,
                headers: { "content-type": "application/json" },
              });
            }
            throw new Error(`Unexpected fetch URL: ${url}`);
          }) as typeof fetch;

          return yield* Effect.gen(function* () {
            const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
            const now = yield* DateTime.now;
            const nowSec = Math.floor(now.epochMilliseconds / 1000);
            const validJwt = signTestJwt({
              alg: "RS256",
              kid: rsaKey.kid,
              privateKey: rsaKey.privateKey,
              payload: {
                iss: "https://joaogabrielfer.cloudflareaccess.com",
                aud: ["aud-j3-integration"],
                email: "owner@joaogabrielfer.com.br",
                sub: "cf-sub-1",
                exp: nowSec + 3600,
              },
            });

            const headerReq = makeRequest({
              headers: {
                host: "j3.joaogabrielfer.com.br",
                origin: "https://j3.joaogabrielfer.com.br",
                "cf-access-jwt-assertion": validJwt,
              },
            });
            const sessionState = yield* serverAuth.getSessionState(headerReq);
            expect(sessionState.authenticated).toBe(true);
            if (sessionState.authenticated) {
              expect(sessionState.scopes).toEqual(
                authScopeResponse(AuthAdministrativeClientScopes).scopes,
              );
            }

            const firstAuth = yield* serverAuth.authenticateHttpRequest(headerReq);
            expect(firstAuth.scopes).toEqual(AuthAdministrativeClientScopes);
            const cookieReq = makeRequest({
              headers: { host: "j3.joaogabrielfer.com.br" },
              cookies: { CF_Authorization: validJwt },
            });
            const secondAuth = yield* serverAuth.authenticateHttpRequest(cookieReq);
            expect(secondAuth.sessionId).toBe(firstAuth.sessionId);
            expect(secondAuth.subject).toBe("cf-access:owner@joaogabrielfer.com.br");

            // Backing session row must support WebSocket tickets seamlessly.
            const wsTicket = yield* serverAuth.issueWebSocketTicket(firstAuth, { use: "rpc" });
            const wsSession = yield* serverAuth.authenticateWebSocketUpgrade(
              makeRequest({
                url: `/ws?wsTicket=${encodeURIComponent(Redacted.value(wsTicket.ticket))}`,
                headers: { host: "j3.joaogabrielfer.com.br" },
              }),
              "rpc",
            );
            expect(wsSession.sessionId).toBe(firstAuth.sessionId);

            // Cross-origin browser request with CF cookie/header must be rejected.
            const crossOriginExit = yield* Effect.exit(
              serverAuth.authenticateHttpRequest(
                makeRequest({
                  headers: {
                    host: "j3.joaogabrielfer.com.br",
                    origin: "https://evil.example",
                    "cf-access-jwt-assertion": validJwt,
                  },
                }),
              ),
            );
            expect(crossOriginExit._tag).toBe("Failure");

            // Forged JWT must fail closed.
            const forgedExit = yield* Effect.exit(
              serverAuth.authenticateHttpRequest(
                makeRequest({
                  headers: {
                    host: "j3.joaogabrielfer.com.br",
                    "cf-access-jwt-assertion": `${validJwt.slice(0, -4)}AAAA`,
                  },
                }),
              ),
            );
            expect(forgedExit._tag).toBe("Failure");
          }).pipe(
            Effect.provide(layerEnvironmentAuth()),
            Effect.ensuring(
              Effect.sync(() => {
                globalThis.fetch = prevFetch;
                vi.unstubAllEnvs();
              }),
            ),
          );
        }),
    );
  },
);

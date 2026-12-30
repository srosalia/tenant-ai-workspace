import { PostgrestClient } from "@supabase/postgrest-js";
import { importJWK, jwtVerify } from "jose";
import { AppError } from "./errors";

export function unavailable(): never {
  throw new AppError("Workspace configuration unavailable.", 503, "CONFIGURATION_ERROR");
}

// Never turn an incomplete authenticated setup into a demo owner session.
export function demoMode(): boolean {
  const mode = process.env.WORKSPACE_MODE?.trim();
  if (mode === "authenticated") return false;
  if ((mode && mode !== "demo") || [
    process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.WORKSPACE_SUPABASE_URL,
    process.env.SUPABASE_PUBLISHABLE_KEY,
    process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.WORKSPACE_JWT_PUBLIC_JWK,
    process.env.WORKSPACE_REST_URL, process.env.WORKSPACE_CHAT_SECRET,
    process.env.STRIPE_SECRET_KEY, process.env.STRIPE_WEBHOOK_SECRET,
    process.env.ANTHROPIC_API_KEY, process.env.OPENAI_API_KEY,
  ].some(value => value?.trim())) unavailable();
  return true;
}

function endpoint(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" && !(url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname))) unavailable();
  if (url.username || url.password || url.search || url.hash) unavailable();
  return url.href.replace(/\/$/, "");
}

export function publicConfig() {
  const url = process.env.WORKSPACE_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key?.startsWith("sb_publishable_")) unavailable();
  return { url: endpoint(url), key };
}

function database(token: string, key: string) {
  const { url } = publicConfig();
  const rest = endpoint(process.env.WORKSPACE_REST_URL?.trim() || url + "/rest/v1");
  return new PostgrestClient(rest, {
    headers: { apikey: key, Authorization: "Bearer " + token },
    fetch: (input, init) => fetch(input, { ...init, cache: "no-store", redirect: "error" }),
  });
}

export function chatSecret(): string {
  const secret = process.env.WORKSPACE_CHAT_SECRET?.trim();
  if (!secret || secret.length < 32) unavailable();
  return secret;
}

export function webhookDatabase() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!key || demoMode()) unavailable();
  return database(key, key);
}

export async function sessionDatabase(request: Request) {
  const authError = new AppError("Valid session required.", 401, "UNAUTHENTICATED");
  const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) throw authError;
  const { url, key } = publicConfig();
  const raw = process.env.WORKSPACE_JWT_PUBLIC_JWK?.trim();
  if (!raw) unavailable();
  const jwk = JSON.parse(raw);
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || jwk.d) unavailable();
  const publicKey = await importJWK(jwk, "ES256");
  const verified = await jwtVerify(token, publicKey, {
    algorithms: ["ES256"], issuer: url + "/auth/v1", audience: "authenticated",
    requiredClaims: ["sub", "exp", "iat", "session_id"],
  }).catch(() => { throw authError; });
  const { sub, role, session_id, is_anonymous } = verified.payload;
  if (typeof sub !== "string" || !sub.trim() || role !== "authenticated" ||
      typeof session_id !== "string" || !session_id.trim() || is_anonymous === true) throw authError;
  return { userId: sub, client: database(token, key) };
}

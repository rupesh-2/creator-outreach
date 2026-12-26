import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

/** Signed separately from unsubscribe links ("demo:" prefix), so one kind of token never works as the other. */
const sign = (id: string) => createHmac("sha256", env.unsubscribeSecret()).update(`demo:${id}`).digest().subarray(0, 16);

/** Unguessable, stateless link to one lead's sample website. */
export const demoToken = (creatorId: string) => `${creatorId}.${sign(creatorId).toString("base64url")}`;
export const demoUrl = (creatorId: string) => `${env.appUrl().replace(/\/$/, "")}/demo/${demoToken(creatorId)}`;

export function verifyDemoToken(token: string): string | null {
  const [id, sig, extra] = token.split(".");
  if (!id || !sig || extra !== undefined || !/^[0-9a-f-]{36}$/.test(id)) return null;
  const given = Buffer.from(sig, "base64url");
  const expected = sign(id);
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}

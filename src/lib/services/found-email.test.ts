import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebPage } from "@/lib/ingestion/web";

const pages = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/lib/ingestion/web", async (original) => ({
  ...(await original<typeof import("@/lib/ingestion/web")>()),
  fetchWebPage: vi.fn(async (url: string) => pages.get(url) ?? { url, final_url: url, title: null, text: null, links: [], emails: [], status: "error", error: "HTTP 404" }),
}));
import { fetchWebPage } from "@/lib/ingestion/web";
import { fetchCreatorWeb } from "./opportunity";

const page = (url: string, over: Partial<WebPage>): WebPage => ({ url, final_url: url, title: null, text: "text", links: [], emails: [], status: "ok", error: null, ...over });

/** Just enough of the query builder: one lead, no stored pages, and an optional do-not-contact entry. */
function fakeDb(lead: Record<string, unknown>, dnc: string[] = []) {
  const updates: Record<string, unknown>[] = [];
  const from = (table: string) => {
    let email: unknown;
    let update: Record<string, unknown> | null = null;
    const rows = () => (table === "do_not_contact" ? dnc.filter((d) => d === email).map(() => ({ id: "d" })) : update ? [{ id: "c1" }] : []);
    const q = {
      select: () => q,
      eq: (col: string, v: unknown) => ((email = col === "email" ? v : email), q),
      is: () => q,
      limit: () => q,
      upsert: () => q,
      update: (u: Record<string, unknown>) => ((update = u), updates.push(u), q),
      maybeSingle: async () => ({ data: lead }),
      then: (done: (r: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(done),
    };
    return q;
  };
  return { db: { from } as unknown as SupabaseClient, updates };
}

describe("fetchCreatorWeb email search", () => {
  beforeEach(() => {
    vi.mocked(fetchWebPage).mockClear();
    pages.clear();
    pages.set("https://acme.com/", page("https://acme.com/", { links: ["https://acme.com/contact"] }));
    pages.set("https://acme.com/contact", page("https://acme.com/contact", { emails: ["info@acme.com"] }));
  });

  it("reads the contact page and saves the email", async () => {
    const { db, updates } = fakeDb({ external_url: "https://acme.com/", bio: null, business_email: null });
    expect(await fetchCreatorWeb(db, "o", "c1")).toMatchObject({ fetched: 2, emailFound: true });
    expect(updates).toEqual([{ business_email: "info@acme.com" }]);
  });

  it("doesn't look further when the lead already has an email", async () => {
    const { db, updates } = fakeDb({ external_url: "https://acme.com/", bio: null, business_email: "joe@acme.com" });
    expect(await fetchCreatorWeb(db, "o", "c1")).toMatchObject({ fetched: 1, emailFound: false });
    expect(updates).toEqual([]);
  });

  it("never saves an address that opted out", async () => {
    const { db, updates } = fakeDb({ external_url: "https://acme.com/", bio: null, business_email: null }, ["info@acme.com"]);
    expect((await fetchCreatorWeb(db, "o", "c1")).emailFound).toBe(false);
    expect(updates).toEqual([]);
  });
});

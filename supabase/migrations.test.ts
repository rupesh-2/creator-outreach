/**
 * Applies the real migration to an in-process Postgres (PGlite) with a minimal
 * stub of Supabase's auth schema, then exercises the constraints and the job queue.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";

const SUPABASE_STUB = `
create role anon; create role authenticated; create role service_role;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
`;

let db: PGlite;
const owner = "00000000-0000-0000-0000-000000000001";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  const dir = path.join(import.meta.dirname, "migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await db.exec(readFileSync(path.join(dir, f), "utf8"));
  await db.exec(`insert into auth.users values ('${owner}')`);
});

describe("schema", () => {
  it("enforces one creator per (owner, platform, handle) and lowercase handles", async () => {
    const ins = (h: string) =>
      db.query(`insert into creators (owner_id, platform, handle, profile_url, data_source) values ($1, 'instagram', $2, 'x', 'csv')`, [owner, h]);
    await ins("mia");
    await expect(ins("mia")).rejects.toThrow(/creators_owner_platform_handle/);
    await expect(ins("Mia")).rejects.toThrow(/check/);
  });

  it("upsert on (owner_id, platform, handle) keeps CRM status", async () => {
    await db.query(`update creators set status = 'contacted' where handle = 'mia'`);
    await db.query(
      `insert into creators (owner_id, platform, handle, profile_url, data_source, followers) values ($1,'instagram','mia','x','apify',123)
       on conflict (owner_id, platform, handle) do update set followers = excluded.followers`,
      [owner],
    );
    const { rows } = await db.query<{ status: string; followers: number }>(`select status, followers from creators where handle='mia'`);
    expect(rows[0]).toEqual({ status: "contacted", followers: 123 });
  });

  it("do-not-contact is unique per handle and per email (case-insensitive)", async () => {
    await db.query(`insert into do_not_contact (owner_id, platform, handle) values ($1,'tiktok','abc')`, [owner]);
    await expect(db.query(`insert into do_not_contact (owner_id, platform, handle) values ($1,'tiktok','ABC')`, [owner])).rejects.toThrow(/dnc_handle/);
    await db.query(`insert into do_not_contact (owner_id, email) values ($1,'a@b.co')`, [owner]);
    await expect(db.query(`insert into do_not_contact (owner_id, email) values ($1,'A@B.co')`, [owner])).rejects.toThrow(/dnc_email/);
    await expect(db.query(`insert into do_not_contact (owner_id) values ($1)`, [owner])).rejects.toThrow(/check/);
  });

  it("claim_jobs claims only runnable jobs, once, and bumps attempts", async () => {
    await db.query(`insert into jobs (owner_id, type) values ($1,'analyze'), ($1,'analyze')`, [owner]);
    await db.query(`insert into jobs (owner_id, type, run_after) values ($1,'analyze', now() + interval '1 hour')`, [owner]);
    const first = await db.query<{ attempts: number; status: string }>(`select * from claim_jobs(5)`);
    expect(first.rows).toHaveLength(2);
    expect(first.rows.every((j) => j.status === "running" && j.attempts === 1)).toBe(true);
    const second = await db.query(`select * from claim_jobs(5)`);
    expect(second.rows).toHaveLength(0);
    const scoped = await db.query(`select * from claim_jobs(5, '00000000-0000-0000-0000-000000000002')`);
    expect(scoped.rows).toHaveLength(0);
  });

  it("score adjustments require a reason and a non-zero delta; scores stay within 0–100", async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into creators (owner_id, platform, handle, profile_url, data_source) values ($1,'instagram','adjtest','x','csv') returning id`,
      [owner],
    );
    const c = rows[0].id;
    await expect(db.query(`insert into score_adjustments (owner_id, creator_id, delta, reason) values ($1,$2,5,'  ')`, [owner, c])).rejects.toThrow(/check/);
    await expect(db.query(`insert into score_adjustments (owner_id, creator_id, delta, reason) values ($1,$2,0,'x')`, [owner, c])).rejects.toThrow(/check/);
    await db.query(`insert into score_adjustments (owner_id, creator_id, delta, reason) values ($1,$2,10,'Confirmed on a call')`, [owner, c]);
    await expect(db.query(`update creators set opportunity_score = 101 where id = $1`, [c])).rejects.toThrow(/check/);
  });

  it("enables RLS with an owner policy on every table", async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`,
    );
    expect(rows.length).toBe(16);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
    const { rows: pol } = await db.query(`select tablename from pg_policies where policyname = 'owner_all'`);
    expect(pol).toHaveLength(16);
  });
});

describe("0006 lead pipeline migration", () => {
  it("maps every old status to the 14-stage pipeline and keeps the data", async () => {
    const pg = new PGlite();
    await pg.exec(SUPABASE_STUB);
    const dir = path.join(import.meta.dirname, "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const before = files.filter((f) => f < "0006");
    for (const f of before) await pg.exec(readFileSync(path.join(dir, f), "utf8"));
    await pg.exec(`insert into auth.users values ('${owner}')`);
    const old = ["discovered", "analyzed", "qualified", "pending_review", "approved", "contacted", "replied", "interested",
      "meeting_scheduled", "partnership_discussion", "collaborated", "not_interested", "do_not_contact"];
    for (const st of old)
      await pg.query(
        `insert into creators (owner_id, platform, handle, profile_url, data_source, status, country) values ($1,'instagram',$2,'x','apify',$3,$4)`,
        [owner, st, st, st === "contacted" ? "AU" : null],
      );
    const { rows: c } = await pg.query<{ id: string }>(`select id from creators where handle = 'collaborated'`);
    await pg.query(`insert into contact_events (owner_id, creator_id, type, from_status, to_status) values ($1,$2,'status_change','partnership_discussion','collaborated')`, [owner, c[0].id]);

    for (const f of files.filter((f) => f >= "0006")) await pg.exec(readFileSync(path.join(dir, f), "utf8"));

    const { rows } = await pg.query<{ handle: string; status: string; lost_reason: string | null; location_confidence: string; closed: boolean }>(
      `select handle, status::text, lost_reason, location_confidence, closed_at is not null as closed from creators`,
    );
    const by = Object.fromEntries(rows.map((r) => [r.handle, r]));
    expect(rows).toHaveLength(old.length);
    expect(Object.fromEntries(rows.map((r) => [r.handle, r.status]))).toEqual({
      discovered: "discovered", analyzed: "research_pending", qualified: "qualified", pending_review: "ready_for_review",
      approved: "ready_for_review", contacted: "contacted", replied: "replied", interested: "interested",
      meeting_scheduled: "discovery_call_scheduled", partnership_discussion: "negotiation", collaborated: "won",
      not_interested: "lost", do_not_contact: "do_not_contact",
    });
    expect(by.not_interested).toMatchObject({ lost_reason: "Not interested", closed: true });
    expect(by.collaborated.closed).toBe(true);
    expect(by.contacted.location_confidence).toBe("possible");
    expect(by.discovered.location_confidence).toBe("unknown");
    const { rows: ev } = await pg.query<{ from_status: string; to_status: string }>(`select from_status::text, to_status::text from contact_events`);
    expect(ev[0]).toEqual({ from_status: "negotiation", to_status: "won" });
    // New platforms and channels are usable after the migration.
    await pg.query(`insert into creators (owner_id, platform, handle, profile_url, data_source) values ($1,'linkedin','in/jane-doe','https://www.linkedin.com/in/jane-doe/','manual')`, [owner]);
    await pg.query(`insert into creators (owner_id, platform, handle, profile_url, data_source) values ($1,'youtube','fitwithjane','https://www.youtube.com/@fitwithjane','manual')`, [owner]);
  }, 60_000); // boots a second in-process Postgres

  it("evidence and score history validate their inputs; prospects dedupe by domain and email", async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into creators (owner_id, platform, handle, profile_url, data_source) values ($1,'x','janebuilds','https://x.com/janebuilds','manual') returning id`,
      [owner],
    );
    const c = rows[0].id;
    await db.query(`insert into evidence (owner_id, creator_id, category, source, excerpt, url) values ($1,$2,'confirmed','manual','Says they book clients by DM','https://x.com/janebuilds/status/1')`, [owner, c]);
    await expect(db.query(`insert into evidence (owner_id, creator_id, category, source, excerpt) values ($1,$2,'rumour','manual','x')`, [owner, c])).rejects.toThrow(/check/);
    await expect(db.query(`insert into evidence (owner_id, creator_id, category, source, excerpt) values ($1,$2,'observed','manual','  ')`, [owner, c])).rejects.toThrow(/check/);
    await expect(db.query(`insert into score_history (owner_id, creator_id, score, version, total, breakdown) values ($1,$2,'opportunity',2,101,'{}')`, [owner, c])).rejects.toThrow(/check/);
    await db.query(`insert into prospects (owner_id, name, website_domain, email) values ($1,'Jane','janefit.com','Jane@JaneFit.com')`, [owner]);
    await expect(db.query(`insert into prospects (owner_id, name, website_domain) values ($1,'Jane again','janefit.com')`, [owner])).rejects.toThrow(/prospects_owner_domain/);
    await expect(db.query(`insert into prospects (owner_id, name, email) values ($1,'Jane again','jane@janefit.com')`, [owner])).rejects.toThrow(/prospects_owner_email/);
    // Deleting a prospect unlinks its accounts instead of deleting them.
    const { rows: p } = await db.query<{ id: string }>(`select id from prospects limit 1`);
    await db.query(`update creators set prospect_id = $1 where id = $2`, [p[0].id, c]);
    await db.query(`delete from prospects where id = $1`, [p[0].id]);
    const { rows: still } = await db.query<{ prospect_id: string | null }>(`select prospect_id from creators where id = $1`, [c]);
    expect(still[0].prospect_id).toBeNull();
  });

  it("settings.scoring_config defaults to {} and must be a JSON object", async () => {
    await db.query(`insert into settings (owner_id) values ($1) on conflict do nothing`, [owner]);
    const { rows } = await db.query<{ scoring_config: unknown }>(`select scoring_config from settings where owner_id = $1`, [owner]);
    expect(rows[0].scoring_config).toEqual({});
    await db.query(`update settings set scoring_config = '{"thresholds":{"high":85}}' where owner_id = $1`, [owner]);
    await expect(db.query(`update settings set scoring_config = '[1,2]' where owner_id = $1`, [owner])).rejects.toThrow(/check/);
  });

  it("proposals validate status/decision consistency; settings carry monthly goals", async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into creators (owner_id, platform, handle, profile_url, data_source) values ($1,'instagram','proposaltest','x','manual') returning id`,
      [owner],
    );
    const c = rows[0].id;
    await db.query(`insert into proposals (owner_id, creator_id, title, amount_usd) values ($1,$2,'Booking site',800)`, [owner, c]);
    await expect(db.query(`insert into proposals (owner_id, creator_id, title, amount_usd) values ($1,$2,' ',800)`, [owner, c])).rejects.toThrow(/check/);
    await expect(db.query(`insert into proposals (owner_id, creator_id, title, amount_usd) values ($1,$2,'x',-1)`, [owner, c])).rejects.toThrow(/check/);
    // A decided proposal needs decided_at, and only declined ones carry a reason.
    await expect(db.query(`insert into proposals (owner_id, creator_id, title, amount_usd, status) values ($1,$2,'x',1,'accepted')`, [owner, c])).rejects.toThrow(/check/);
    await expect(
      db.query(`insert into proposals (owner_id, creator_id, title, amount_usd, status, decided_at, decline_reason) values ($1,$2,'x',1,'accepted',now(),'why')`, [owner, c]),
    ).rejects.toThrow(/check/);
    await db.query(`insert into proposals (owner_id, creator_id, title, amount_usd, status, decided_at, decline_reason) values ($1,$2,'x',1,'declined',now(),'no budget')`, [owner, c]);
    const { rows: g } = await db.query<{ monthly_client_goal: number; monthly_revenue_goal_usd: string }>(
      `select monthly_client_goal, monthly_revenue_goal_usd from settings where owner_id = $1`,
      [owner],
    );
    expect(g[0].monthly_client_goal).toBe(2);
    expect(Number(g[0].monthly_revenue_goal_usd)).toBe(1000);
    await db.query(`delete from creators where id = $1`, [c]);
    const { rows: left } = await db.query(`select 1 from proposals where creator_id = $1`, [c]);
    expect(left).toHaveLength(0);
  });
});

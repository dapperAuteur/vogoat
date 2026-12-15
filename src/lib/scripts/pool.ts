import { and, asc, eq, inArray, lt } from "drizzle-orm";
import type { Db } from "@/db/client";
import { daily, script, take } from "@/db/schema";
import { shiftDay, type DayKey } from "@/lib/game/day";
import { seededRandom } from "@/lib/game/random";

// Script recycling (BAM, 2026-12-15): the one eligibility rule for pairing a script into a
// daily, shared by the authoring queue, the swap action and the never-dark fallback. A script
// with status `use` or `backlog` may be paired today when it is
//   fresh:    never paired (`used_on` is null);
//   unheard:  paired into a past daily that got no submitted take (the day passed, nobody
//             entered, so the line goes back into the queue; a draft whose date passed
//             unpublished counts too);
//   recycled: last paired RECYCLE_AFTER_DAYS or more days ago, heard or not.
// A script paired into today's or a future daily is never eligible. `script.used_on` means
// "last paired on" and is overwritten each time the script is paired again.

/** Days after its last pairing that every script comes back, heard or not. BAM sets this. */
export const RECYCLE_AFTER_DAYS = 90;

export type PoolStatus = "use" | "backlog";

/** Why a script may be paired today. */
export type Eligibility = "fresh" | "unheard" | "recycled";

export type PoolScript = {
  id: string;
  body: string;
  status: PoolStatus;
  usedOn: string | null;
  createdAt: Date;
  eligibility: Eligibility;
};

/** Which approved status leads the fresh group: authoring wants `use`, the fallback `backlog`. */
export type FreshOrder = "use-first" | "backlog-first";

type ScriptRow = { id: string; body: string; status: string; usedOn: string | null; createdAt: Date };

/** The day a script last paired on `usedOn` comes back regardless of entries. */
export function recycleDate(usedOn: string): DayKey {
  return shiftDay(usedOn as DayKey, RECYCLE_AFTER_DAYS);
}

/** Key for the set of pairings that received a submitted take. */
export function pairingKey(scriptId: string, dayDate: string): string {
  return `${scriptId}:${dayDate}`;
}

/**
 * The rule itself, pure. `heard` says whether the daily the script was last paired into
 * (`daily.script_id = script.id` and `daily.day_date = script.used_on`) has a submitted take.
 * Day keys compare as strings (YYYY-MM-DD), like the rest of the game.
 */
export function classifyScript(s: { status: string; usedOn: string | null }, args: { today: DayKey; heard: boolean }): Eligibility | null {
  if (s.status !== "use" && s.status !== "backlog") return null;
  if (s.usedOn === null) return "fresh";
  if (s.usedOn >= args.today) return null;
  if (!args.heard) return "unheard";
  if (recycleDate(s.usedOn) <= args.today) return "recycled";
  return null;
}

/**
 * Sort key for the returning group. Seeded by the script and the date it last paired on, so
 * the order changes every time a script comes back, differs from creation order, and two
 * runs on the same day agree (deterministic, like the recipe sampler).
 */
export function recycleSortKey(scriptId: string, usedOn: string): number {
  return seededRandom(`recycle:${scriptId}:${usedOn}`)();
}

/**
 * Pure half of `eligibleScripts`: filters and orders rows. Fresh scripts first, `freshOrder`
 * status ahead, then `created_at` (the rows arrive in that order); then the unheard and
 * recycled ones in the seeded shuffle.
 */
export function orderPool(rows: readonly ScriptRow[], args: { today: DayKey; heard: ReadonlySet<string>; freshOrder: FreshOrder }): PoolScript[] {
  const pool: PoolScript[] = [];
  for (const r of rows) {
    const heard = r.usedOn !== null && args.heard.has(pairingKey(r.id, r.usedOn));
    const eligibility = classifyScript(r, { today: args.today, heard });
    if (eligibility) pool.push({ ...r, status: r.status as PoolStatus, eligibility });
  }
  const lead: PoolStatus = args.freshOrder === "use-first" ? "use" : "backlog";
  const fresh = pool.filter((s) => s.eligibility === "fresh");
  const returning = pool
    .filter((s) => s.eligibility !== "fresh")
    .map((s) => ({ s, key: recycleSortKey(s.id, s.usedOn as string) }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.s);
  return [...fresh.filter((s) => s.status === lead), ...fresh.filter((s) => s.status !== lead), ...returning];
}

/** (script, day) pairings before `today` whose daily has at least one submitted take. */
export async function heardPairings(db: Db, today: DayKey): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ scriptId: daily.scriptId, dayDate: daily.dayDate })
    .from(daily)
    .innerJoin(take, eq(take.dailyId, daily.id))
    .where(and(eq(take.status, "submitted"), lt(daily.dayDate, today)));
  return new Set(rows.map((r) => pairingKey(r.scriptId, r.dayDate)));
}

/** Every script that may be paired today, in pairing order (see `orderPool`). */
export async function eligibleScripts(db: Db, args: { today: DayKey; freshOrder: FreshOrder }): Promise<PoolScript[]> {
  const [rows, heard] = await Promise.all([
    db
      .select({ id: script.id, body: script.body, status: script.status, usedOn: script.usedOn, createdAt: script.createdAt })
      .from(script)
      .where(inArray(script.status, ["backlog", "use"]))
      .orderBy(asc(script.createdAt)),
    heardPairings(db, args.today),
  ]);
  return orderPool(rows, { today: args.today, heard, freshOrder: args.freshOrder });
}

/** The rule for one script, as the swap action needs it. */
export async function scriptEligibility(db: Db, s: { id: string; status: string; usedOn: string | null }, today: DayKey): Promise<Eligibility | null> {
  if (s.usedOn === null || s.usedOn >= today) return classifyScript(s, { today, heard: false });
  const rows = await db
    .select({ id: take.id })
    .from(take)
    .innerJoin(daily, eq(daily.id, take.dailyId))
    .where(and(eq(daily.scriptId, s.id), eq(daily.dayDate, s.usedOn), eq(take.status, "submitted")))
    .limit(1);
  return classifyScript(s, { today, heard: rows.length > 0 });
}

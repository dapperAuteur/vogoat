import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import * as schema from "@/db/schema";
import { extendQueue, swapScript } from "@/lib/authoring/core";
import { getDailyForToday } from "@/lib/daily/get-daily";
import { deriveCreature } from "@/lib/game/creature";
import { shiftDay, type DayKey } from "@/lib/game/day";
import { recipeFromId } from "@/lib/game/recipe";
import { RECYCLE_AFTER_DAYS, classifyScript, eligibleScripts, orderPool, recycleDate } from "@/lib/scripts/pool";

// Script recycling (plans/02, BAM 2026-12-15): fresh, unheard and recycled scripts share one
// eligibility rule; the authoring queue, the swap action and the never-dark fallback all use it.

const client = new PGlite();
const pg = drizzle(client, { schema });
const db = pg as unknown as Db;
const TODAY: DayKey = "2026-12-15";
const USER = "player1";
let recipeCounter = 1000;

type Status = (typeof schema.scriptStatusEnum.enumValues)[number];

async function addScript(body: string, status: Status = "use", id?: string) {
  const [row] = await db.insert(schema.script).values({ id, body, batch: 1, status }).returning();
  return row;
}

/** Pairs a script into a daily on `dayDate` the way the app does: a daily row plus `used_on`. */
async function pairInto(scriptId: string, dayDate: DayKey, status: schema.DailyStatus = "published") {
  const recipeId = recipeCounter++;
  const recipe = recipeFromId(recipeId);
  const derived = deriveCreature(recipe, recipeId);
  const [c] = await db.insert(schema.creature).values({ name: derived.name, baseAnimal: derived.baseAnimal, layers: derived.layers }).returning();
  const [d] = await db.insert(schema.daily).values({ dayDate, recipeId, recipe, scriptId, creatureId: c.id, status }).returning();
  await db.update(schema.script).set({ usedOn: dayDate }).where(eq(schema.script.id, scriptId));
  return d;
}

async function submittedTake(dailyId: string) {
  await db.insert(schema.take).values({ userId: USER, dailyId, takeNumber: 1, status: "submitted" });
}

async function usedOnOf(scriptId: string) {
  const [row] = await db.select({ usedOn: schema.script.usedOn }).from(schema.script).where(eq(schema.script.id, scriptId));
  return row.usedOn;
}

async function scriptOfDaily(dayDate: DayKey) {
  const [row] = await db.select({ scriptId: schema.daily.scriptId }).from(schema.daily).where(eq(schema.daily.dayDate, dayDate));
  return row?.scriptId ?? null;
}

beforeAll(async () => {
  await migrate(pg, { migrationsFolder: "./src/db/migrations" });
  await db.insert(schema.user).values({ id: USER, name: "Player", email: "player@example.com" });
});
beforeEach(async () => {
  await db.delete(schema.take);
  await db.delete(schema.daily);
  await db.delete(schema.creature);
  await db.delete(schema.script);
});
afterAll(async () => {
  await client.close();
});

describe("script pool: recycling", () => {
  it("1. a script paired on a past day with no submitted take is eligible again, and extendQueue pairs it", async () => {
    const a = await addScript("Script A.");
    await pairInto(a.id, "2026-12-01");
    // A draft whose date passed unpublished counts as unheard too.
    const b = await addScript("Script B.", "backlog");
    await pairInto(b.id, "2026-12-10", "draft");

    const pool = await eligibleScripts(db, { today: TODAY, freshOrder: "use-first" });
    expect(pool.map((s) => [s.id, s.eligibility])).toEqual(expect.arrayContaining([[a.id, "unheard"], [b.id, "unheard"]]));
    expect(pool).toHaveLength(2);

    const result = await extendQueue(db, { today: TODAY, days: 2 });
    if (!result.ok) throw new Error(result.code);
    expect(result.data).toEqual({ created: 2, skippedNoScript: 0 });
    const paired = [await scriptOfDaily(TODAY), await scriptOfDaily(shiftDay(TODAY, 1))];
    expect(new Set(paired)).toEqual(new Set([a.id, b.id]));
    // used_on means "last paired on": overwritten with the new date.
    expect([await usedOnOf(a.id), await usedOnOf(b.id)].sort()).toEqual([TODAY, shiftDay(TODAY, 1)]);
  });

  it("2. a heard script is not eligible before the period and is eligible after it", async () => {
    const b = await addScript("Script B.");
    const d = await pairInto(b.id, "2026-12-01");
    await submittedTake(d.id);

    expect(await eligibleScripts(db, { today: TODAY, freshOrder: "use-first" })).toEqual([]);
    const early = await extendQueue(db, { today: TODAY, days: 1 });
    expect(early.ok && early.data).toEqual({ created: 0, skippedNoScript: 1 });

    expect(RECYCLE_AFTER_DAYS).toBe(90);
    const back = recycleDate("2026-12-01");
    expect(back).toBe("2027-03-01");
    const heardB = { status: "use", usedOn: "2026-12-01" };
    expect(classifyScript(heardB, { today: shiftDay(back, -1), heard: true })).toBeNull();
    expect(classifyScript(heardB, { today: back, heard: true })).toBe("recycled");
    // Invariant 3 still holds: only use and backlog scripts are ever eligible.
    expect(classifyScript({ status: "never", usedOn: null }, { today: TODAY, heard: false })).toBeNull();
    expect(classifyScript({ status: "candidate", usedOn: "2026-01-01" }, { today: TODAY, heard: false })).toBeNull();

    const pool = await eligibleScripts(db, { today: back, freshOrder: "use-first" });
    expect(pool.map((s) => [s.id, s.eligibility])).toEqual([[b.id, "recycled"]]);
    const late = await extendQueue(db, { today: back, days: 1 });
    expect(late.ok && late.data).toEqual({ created: 1, skippedNoScript: 0 });
    expect(await scriptOfDaily(back)).toBe(b.id);
    expect(await usedOnOf(b.id)).toBe(back);
  });

  it("3. a script paired into today's or a future daily is never eligible", async () => {
    const c = await addScript("Script C.");
    await pairInto(c.id, TODAY, "approved");
    const d = await addScript("Script D.");
    await pairInto(d.id, shiftDay(TODAY, 5), "draft");

    expect(await eligibleScripts(db, { today: TODAY, freshOrder: "use-first" })).toEqual([]);
    expect(classifyScript({ status: "use", usedOn: TODAY }, { today: TODAY, heard: false })).toBeNull();
    expect(classifyScript({ status: "use", usedOn: shiftDay(TODAY, 5) }, { today: TODAY, heard: false })).toBeNull();
    const result = await extendQueue(db, { today: TODAY, days: 7 });
    expect(result.ok && result.data).toEqual({ created: 0, skippedNoScript: 5 });
  });

  it("4. recycled scripts come out shuffled, differently each pass, and the same on a second call", async () => {
    // Pure order: six scripts created in order 1..6, all paired on one day and unheard.
    const ids = Array.from({ length: 6 }, (_, i) => `00000000-0000-4000-8000-00000000000${i + 1}`);
    const rows = (usedOn: string) =>
      ids.map((id, i) => ({ id, body: `Script ${i + 1}.`, status: "use", usedOn, createdAt: new Date(2026, 0, 1, 0, i) }));
    const args = { today: TODAY, heard: new Set<string>(), freshOrder: "use-first" as const };
    const pass1 = orderPool(rows("2026-11-01"), args).map((s) => s.id.slice(-1)).join("");
    const pass2 = orderPool(rows("2026-12-01"), args).map((s) => s.id.slice(-1)).join("");
    expect(pass1).toBe("435216");
    expect(pass1).not.toBe("123456");
    expect(pass2).toBe("143562");
    expect(pass2).not.toBe(pass1);
    expect(orderPool(rows("2026-11-01"), args).map((s) => s.id.slice(-1)).join("")).toBe(pass1);

    // Through the database: two recycled scripts reverse both creation and first-pairing order,
    // fresh scripts lead in the caller's status order, and a second call agrees with the first.
    const one = await addScript("Script 1.", "use", ids[0]);
    await pairInto(one.id, "2026-10-25");
    const two = await addScript("Script 2.", "use", ids[1]);
    await pairInto(two.id, "2026-11-01");
    const freshUse = await addScript("Fresh use.", "use");
    const freshBacklog = await addScript("Fresh backlog.", "backlog");

    const useFirst = await eligibleScripts(db, { today: TODAY, freshOrder: "use-first" });
    expect(useFirst.map((s) => s.id)).toEqual([freshUse.id, freshBacklog.id, two.id, one.id]);
    expect(useFirst.map((s) => s.eligibility)).toEqual(["fresh", "fresh", "unheard", "unheard"]);
    const backlogFirst = await eligibleScripts(db, { today: TODAY, freshOrder: "backlog-first" });
    expect(backlogFirst.map((s) => s.id)).toEqual([freshBacklog.id, freshUse.id, two.id, one.id]);
    const again = await eligibleScripts(db, { today: TODAY, freshOrder: "use-first" });
    expect(again.map((s) => s.id)).toEqual(useFirst.map((s) => s.id));
  });

  it("5. swapScript accepts a recycled script and refuses one paired today or later", async () => {
    const g = await addScript("Script G.");
    const draft = await pairInto(g.id, shiftDay(TODAY, 1), "draft");
    const h = await addScript("Script H.");
    const heardDay = await pairInto(h.id, "2026-09-01");
    await submittedTake(heardDay.id);
    const i = await addScript("Script I.");
    await pairInto(i.id, TODAY);
    const j = await addScript("Script J.");
    await pairInto(j.id, shiftDay(TODAY, 2), "draft");

    const todayRefused = await swapScript(db, draft.id, i.id, TODAY);
    expect(!todayRefused.ok && todayRefused.code).toBe("bad_script");
    const futureRefused = await swapScript(db, draft.id, j.id, TODAY);
    expect(!futureRefused.ok && futureRefused.code).toBe("bad_script");

    // H was heard 105 days ago: recycled, so the swap goes through.
    const swapped = await swapScript(db, draft.id, h.id, TODAY);
    expect(swapped.ok).toBe(true);
    expect(await scriptOfDaily(draft.dayDate as DayKey)).toBe(h.id);
    expect(await usedOnOf(h.id)).toBe(draft.dayDate);
    // G had never been paired before, so it returns to the pool fresh.
    expect(await usedOnOf(g.id)).toBeNull();

    // Swapping H back out restores its previous pairing: used_on means "last paired on".
    const back = await swapScript(db, draft.id, g.id, TODAY);
    expect(back.ok).toBe(true);
    expect(await usedOnOf(h.id)).toBe("2026-09-01");
    expect(await usedOnOf(g.id)).toBe(draft.dayDate);
  });

  it("6. with no fresh script left, the never-dark fallback pairs a recycled script instead of throwing", async () => {
    const k = await addScript("Script K.", "backlog");
    await pairInto(k.id, "2026-12-01");
    const opts = { timeZone: "UTC", launchDate: "2026-09-01" };

    const view = await getDailyForToday(db, { ...opts, now: new Date("2026-12-15T12:00:00Z") });
    expect(view.status).toBe("auto");
    expect(view.script.id).toBe(k.id);
    expect(await usedOnOf(k.id)).toBe(TODAY);

    // Fresh scripts still go first: the next day K is unheard again, but fresh L wins.
    const l = await addScript("Script L.", "backlog");
    const next = await getDailyForToday(db, { ...opts, now: new Date("2026-12-16T12:00:00Z") });
    expect(next.script.id).toBe(l.id);
    expect(await usedOnOf(k.id)).toBe(TODAY);
  });
});

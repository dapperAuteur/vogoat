import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { getArchiveDay } from "@/lib/archive";
import { dayKey } from "@/lib/game/day";
import { env } from "@/lib/env";

/**
 * A day with no specimen answers a real 404 (plans/bugs/01).
 *
 * The root `loading.tsx` wraps every page in a Suspense boundary, so `/day/[date]` starts
 * streaming (status 200 sent) before its database lookup can call `notFound()`, and the visitor
 * got the not-found page with HTTP 200. Next's own advice for this case is to check the slug in
 * Proxy, before anything streams (node_modules/next/dist/docs, loading.md "Status codes").
 *
 * Unknown days are rewritten to a path no route matches, so Next serves its not-found page with a
 * 404 status, rendered on the server inside the root layout (header and footer), exactly like any
 * other mistyped URL. Known days pass straight through. The check is the page's own lookup
 * (`getArchiveDay`, same arguments), so the two cannot disagree about which days exist.
 *
 * If the lookup itself fails (database down), the request passes through and the page decides,
 * as it did before this file existed.
 */
export const config = { matcher: "/day/:date" };

/** A path no route matches: rewriting here renders the root not-found page with status 404. */
export const NO_SUCH_DAY_PATH = "/_vogoat/no-such-day";

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const segment = request.nextUrl.pathname.split("/")[2] ?? "";
  let date: string;
  try {
    date = decodeURIComponent(segment);
  } catch {
    return NextResponse.rewrite(new URL(NO_SUCH_DAY_PATH, request.url));
  }

  try {
    const db = await getDb();
    const day = await getArchiveDay(db, date, dayKey(new Date(), env.DAILY_TIMEZONE), env.LAUNCH_DATE);
    if (day) return NextResponse.next();
  } catch {
    return NextResponse.next();
  }
  return NextResponse.rewrite(new URL(NO_SUCH_DAY_PATH, request.url));
}

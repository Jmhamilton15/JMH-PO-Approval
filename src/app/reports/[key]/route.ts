import { csvResponse } from "@/lib/csv";
import { REPORTS, ReportKey } from "@/lib/reports";
import { requireUser } from "@/lib/session";
import { viewerFor, visiblePoIds } from "@/lib/access";
import { isAdmin } from "@/lib/visibility";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const name = key.replace(/\.csv$/, "") as ReportKey;
  const rep = REPORTS[name];
  if (!rep) return new Response("Not found", { status: 404 });
  const q = new URL(req.url).searchParams;
  const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) ? new Date(v) : undefined);
  const from = day(q.get("from"));
  // "to" is inclusive of the whole day.
  const toDay = day(q.get("to"));
  const to = toDay ? new Date(toDay.getTime() + 86_400_000) : undefined;
  const viewer = await viewerFor(await requireUser());
  const poIds = isAdmin(viewer) ? undefined : await visiblePoIds(viewer);
  const body = await rep.fn({ from, to, poIds });
  const stamp = new Date().toISOString().slice(0, 10);
  return csvResponse(body, `${name}-${from ? q.get("from") : "all"}-to-${toDay ? q.get("to") : stamp}.csv`);
}

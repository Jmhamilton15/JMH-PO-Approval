import { csvResponse, posToCsv } from "@/lib/csv";
import { requireUser } from "@/lib/session";
import { viewerFor, visiblePoIds } from "@/lib/access";
import { isAdmin } from "@/lib/visibility";

export const dynamic = "force-dynamic";

export async function GET() {
  const viewer = await viewerFor(await requireUser());
  const ids = isAdmin(viewer) ? undefined : { in: [...(await visiblePoIds(viewer))] };
  return csvResponse(await posToCsv({ status: "APPROVED", ...(ids ? { id: ids } : {}) }), `approved-pos-${new Date().toISOString().slice(0, 10)}.csv`);
}

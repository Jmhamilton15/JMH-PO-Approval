import { csvResponse, posToCsv } from "@/lib/csv";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { userCanViewPo } from "@/lib/access";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await userCanViewPo(await requireUser(), id))) return new Response("Not found", { status: 404 });
  const po = await prisma.purchaseOrder.findUnique({ where: { id }, select: { reqNumber: true, poNumber: true } });
  if (!po) return new Response("Not found", { status: 404 });
  return csvResponse(await posToCsv({ id }), `${po.poNumber ?? po.reqNumber}.csv`);
}

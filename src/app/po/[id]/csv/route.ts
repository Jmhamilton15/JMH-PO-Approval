import { csvResponse, posToCsv } from "@/lib/csv";
import { prisma } from "@/lib/db";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const po = await prisma.purchaseOrder.findUnique({ where: { id }, select: { reqNumber: true, poNumber: true } });
  if (!po) return new Response("Not found", { status: 404 });
  return csvResponse(await posToCsv({ id }), `${po.poNumber ?? po.reqNumber}.csv`);
}

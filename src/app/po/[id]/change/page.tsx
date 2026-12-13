import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { SpendType } from "@/lib/doa";
import { usd } from "@/lib/format";
import { activeDoa, canRequestChange } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import ChangeForm from "@/components/ChangeForm";
import { userCanViewPo } from "@/lib/access";

export default async function ChangePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await requireUser();
  if (!(await userCanViewPo(me, id))) notFound();
  const po = await prisma.purchaseOrder.findUnique({ where: { id }, include: { site: true, vendor: true, lines: { orderBy: { lineNo: "asc" } } } });
  if (!po) notFound();
  const pendingChange = await prisma.changeOrder.findFirst({ where: { poId: id, status: "PENDING" } });
  const allowed = await canRequestChange(me.id, po);
  const doa = await activeDoa();
  return (
    <>
      <h1>Change {po.poNumber} ({po.vendor.name}, {usd(po.total)})</h1>
      {!allowed || pendingChange ? (
        <div className="error">
          {pendingChange ? "A change to this PO is already waiting for approval." : "Only the requester or a buyer at this site can change an approved PO."}
        </div>
      ) : (
        <ChangeForm
          poId={po.id}
          oldTotal={Number(po.total)}
          spendType={po.spendType as SpendType}
          siteCode={po.site.code}
          isIntercompany={po.isIntercompany}
          isLegal={po.isLegal}
          config={doa.config}
          lines={po.lines.map((l) => ({ qty: String(Number(l.qty)), uom: l.uom, partNo: l.partNo ?? "", description: l.description, unitPrice: String(Number(l.unitPrice)) }))}
        />
      )}
    </>
  );
}

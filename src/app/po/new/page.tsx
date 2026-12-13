import Link from "next/link";
import { prisma } from "@/lib/db";
import { dOnly, STATUS_CLASS, usd } from "@/lib/format";
import { activeDoa } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import { canViewPo, viewerFor } from "@/lib/access";
import PoForm, { Initial } from "@/components/PoForm";
import Icon from "@/components/Icon";
import type { SiteCodeRow } from "@/lib/site-codes";

export default async function NewPo({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  const me = await requireUser();
  // A PO you can't see can't be copied either.
  const allowed = from ? await canViewPo(await viewerFor(me), from) : false;
  const [sites, vendors, doa, source, recent, siteCodes] = await Promise.all([
    prisma.site.findMany({ orderBy: { code: "asc" } }),
    prisma.vendor.findMany({ orderBy: { name: "asc" } }),
    activeDoa(),
    from && allowed ? prisma.purchaseOrder.findUnique({ where: { id: from }, include: { lines: { orderBy: { lineNo: "asc" } }, vendor: true } }) : null,
    prisma.purchaseOrder.findMany({
      where: { requesterId: me.id, status: { in: ["APPROVED", "PENDING"] } },
      orderBy: { submittedAt: "desc" },
      take: 6,
      include: { vendor: true, lines: { orderBy: { lineNo: "asc" }, take: 1 } },
    }),
    prisma.siteCode.findMany({ orderBy: { code: "asc" }, select: { siteId: true, kind: true, code: true, description: true } }),
  ]);
  const codes: Record<string, { GL: SiteCodeRow[]; CC: SiteCodeRow[] }> = {};
  for (const c of siteCodes) (codes[c.siteId] ??= { GL: [], CC: [] })[c.kind === "CC" ? "CC" : "GL"].push({ code: c.code, description: c.description });
  const defaultSite = me.roles.find((r) => r.siteId)?.siteId ?? sites[0]?.id;
  const initial: Initial | undefined = source
    ? {
        copiedFrom: { id: source.id, ref: source.poNumber ?? source.reqNumber },
        siteId: source.siteId,
        vendorId: source.vendorId,
        spendType: source.spendType as "DIRECT" | "INDIRECT",
        isLegal: source.isLegal,
        confidential: source.confidential,
        glAccount: source.glAccount,
        costCenter: source.costCenter,
        projectCode: source.projectCode ?? "",
        fobPoint: source.fobPoint ?? "",
        freightTerms: source.freightTerms ?? "",
        paymentTerms: source.paymentTerms ?? "",
        shipVia: source.shipVia ?? "",
        lastJustification: source.justification,
        lines: source.lines.map((l) => ({ qty: String(Number(l.qty)), uom: l.uom, partNo: l.partNo ?? "", description: l.description, unitPrice: String(Number(l.unitPrice)) })),
      }
    : undefined;

  return (
    <>
      <h1>{source ? "Buy again" : "New purchase requisition"}</h1>
      {source ? (
        <div className="note">
          Copied from <Link href={`/po/${source.id}`}>{initial!.copiedFrom.ref}</Link> ({source.vendor.name}, {dOnly(source.submittedAt)}).
          Check the prices against a current quote, then write why it&apos;s needed this time. The quote reference, needed-by date and attachments
          are not copied. It goes through the full approval route like any new requisition.
        </div>
      ) : (
        <div className="note">
          Enter the total financial commitment. For a multi-year contract, enter every year (for example $200k a year
          for 2 years is $400k). Choose direct material or indirect to pick the DOA. The approval route updates as you type.
        </div>
      )}
      {!source && recent.length > 0 && (
        <div className="card">
          <h2>Buy again</h2>
          <p className="muted" style={{ marginTop: -6 }}>Start from one of your recent requisitions. Everything is copied except the justification, quote and dates.</p>
          <div className="recent">
            {recent.map((p) => (
              <Link key={p.id} className="recentitem" href={`/po/new?from=${p.id}`}>
                <span className="ri-top"><b>{p.vendor.name}</b><span className={STATUS_CLASS[p.status]}>{p.status === "APPROVED" ? "Approved" : "Pending"}</span></span>
                <span className="muted">{p.lines[0]?.description}</span>
                <span className="ri-bot"><span>{p.poNumber ?? p.reqNumber}</span><b>{usd(p.total)}</b></span>
                <span className="ri-go"><Icon name="swap" size={14} /> Buy again</span>
              </Link>
            ))}
          </div>
        </div>
      )}
      <PoForm
        key={source?.id ?? "new"}
        defaultSiteId={defaultSite}
        sites={sites.map((s) => ({ id: s.id, code: s.code, name: s.name }))}
        vendors={vendors.map((v) => ({ id: v.id, label: v.isNew ? `${v.name} (new, not set up)` : `${v.number} ${v.name}`, isIntercompany: v.isIntercompany }))}
        config={doa.config}
        codes={codes}
        initial={initial}
      />
    </>
  );
}

import { prisma } from "@/lib/db";
import { activeDoa } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import PoForm from "@/components/PoForm";

export default async function NewPo() {
  const me = await requireUser();
  const [sites, vendors, gls, doa] = await Promise.all([
    prisma.site.findMany({ orderBy: { code: "asc" } }),
    prisma.vendor.findMany({ orderBy: { name: "asc" } }),
    prisma.glAccount.findMany({ orderBy: { number: "asc" } }),
    activeDoa(),
  ]);
  const defaultSite = me.roles.find((r) => r.siteId)?.siteId ?? sites[0]?.id;
  return (
    <>
      <h1>New purchase requisition</h1>
      <div className="note">
        Enter the total financial commitment. For a multi-year contract, enter every year (for example $200k a year
        for 2 years is $400k). Direct or indirect is set by the GL account, and the approval route updates as you type.
      </div>
      <PoForm
        defaultSiteId={defaultSite}
        sites={sites.map((s) => ({ id: s.id, code: s.code, name: s.name }))}
        vendors={vendors.map((v) => ({ id: v.id, label: v.isNew ? `${v.name} (new, not set up)` : `${v.number} ${v.name}`, isIntercompany: v.isIntercompany }))}
        gls={gls.map((g) => ({ id: g.id, label: `${g.number} ${g.name}`, spendType: g.spendType as "DIRECT" | "INDIRECT", isLegal: g.isLegal }))}
        config={doa.config}
      />
    </>
  );
}

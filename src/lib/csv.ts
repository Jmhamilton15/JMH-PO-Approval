import { prisma } from "./db";
import { roleLabel } from "./po-service";

export const esc = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Quote everything and neutralise spreadsheet formula injection.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

const HEADER = [
  "po_number", "revision", "req_number", "status", "site", "vendor_number", "vendor_name", "new_vendor", "gl_account", "spend_type",
  "cost_center", "project_code", "payment_terms", "freight_terms", "fob_point", "ship_via", "quote_ref",
  "needed_by", "line_no", "qty", "uom", "part_no", "description", "unit_price", "extended", "po_total",
  "requester", "final_approver", "approved_at", "doa_version",
];

/** One row per PO line, ready to key or load into the ERP. */
export async function posToCsv(where: { id?: string | { in: string[] }; status?: string }) {
  const pos = await prisma.purchaseOrder.findMany({
    where,
    orderBy: { submittedAt: "asc" },
    include: {
      site: true, vendor: true, requester: true, doaVersion: true,
      lines: { orderBy: { lineNo: "asc" } },
      steps: { orderBy: { seq: "asc" }, include: { actedBy: true } },
    },
  });
  const rows = [HEADER.join(",")];
  for (const p of pos) {
    const last = [...p.steps].reverse().find((s) => s.status === "APPROVED");
    for (const l of p.lines) {
      rows.push(
        [
          p.poNumber, p.revision, p.reqNumber, p.status, p.site.code, p.vendor.isNew ? "" : p.vendor.number, p.vendor.name, p.newVendor ? "Y" : "N", p.glAccount, p.spendType,
          p.costCenter, p.projectCode, p.paymentTerms, p.freightTerms, p.fobPoint, p.shipVia, p.quoteRef,
          p.neededBy?.toISOString().slice(0, 10), l.lineNo, l.qty, l.uom, l.partNo, l.description, l.unitPrice, l.extended, p.total,
          p.requester.name, last ? `${last.actedBy?.name} (${roleLabel(last.role)})` : "", p.closedAt?.toISOString(), p.doaVersion.versionNo,
        ].map(esc).join(","),
      );
    }
  }
  return rows.join("\r\n") + "\r\n";
}

export const csvResponse = (body: string, name: string) =>
  new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, "_")}"` } });

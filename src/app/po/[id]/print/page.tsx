import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { dOnly, dt, usd } from "@/lib/format";
import { roleLabel } from "@/lib/po-service";
import PrintButton from "@/components/PrintButton";
import { requireUser } from "@/lib/session";
import { userCanViewPo } from "@/lib/access";

// Laid out after the current Excel "Requisition on Purchasing Department" form,
// with the single signature line replaced by the full electronic DOA approval record.
export default async function PrintPo({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await userCanViewPo(await requireUser(), id))) notFound();
  const po = await prisma.purchaseOrder.findUnique({
    where: { id },
    include: {
      site: true, vendor: true, requester: true, doaVersion: true,
      lines: { orderBy: { lineNo: "asc" } },
      attachments: { select: { fileName: true }, orderBy: { uploadedAt: "asc" } },
      steps: { orderBy: { seq: "asc" }, include: { actedBy: true, onBehalfOf: true } },
    },
  });
  if (!po) notFound();
  const cell = { border: "1px solid #333", padding: "4px 6px", verticalAlign: "top" as const };
  const head = { ...cell, fontSize: 10, fontWeight: 700, background: "#eee" };
  return (
    <div className="card" style={{ maxWidth: 900, margin: "0 auto" }}>
      <p className="noprint"><PrintButton /></p>
      {po.status !== "APPROVED" && (
        <div className="error" style={{ textAlign: "center", fontWeight: 700 }}>
          NOT APPROVED ({po.status}). DO NOT ISSUE TO VENDOR.
        </div>
      )}
      <h1 style={{ textAlign: "center", letterSpacing: 1 }}>REQUISITION ON PURCHASING DEPARTMENT</h1>
      <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 8 }}>
        <tbody>
          <tr>
            <td style={cell} rowSpan={4}>
              <div style={{ fontSize: 10, fontWeight: 700 }}>VENDOR</div>
              {po.vendor.name}<br />Vendor #: {po.vendor.isNew ? "NEW VENDOR, not yet set up" : po.vendor.number}
            </td>
            <td style={head}>P.O. NO.</td><td style={cell}>{po.poNumber ? `${po.poNumber}${po.revision ? ` rev ${po.revision}` : ""}` : "(assigned on approval)"}</td>
          </tr>
          <tr><td style={head}>REQUISITION NO.</td><td style={cell}>{po.reqNumber}</td></tr>
          <tr><td style={head}>DATE</td><td style={cell}>{dOnly(po.submittedAt)}</td></tr>
          <tr><td style={head}>MATERIAL REQUIRED AT OUR PLANT NOT BEFORE</td><td style={cell}>{dOnly(po.neededBy)}</td></tr>
        </tbody>
      </table>
      <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 8 }}>
        <tbody>
          <tr>
            {["F.O.B. POINT", "FREIGHT TERMS", "PAYMENT TERMS", "ISSUED BY", "ACCT / COST CENTER", "PROJECT", "SHIP VIA", "QUOTATION NO."].map((h) => (
              <td key={h} style={head}>{h}</td>
            ))}
          </tr>
          <tr>
            {[po.fobPoint, po.freightTerms, po.paymentTerms, po.requester.name, po.costCenter, po.projectCode, po.shipVia, po.quoteRef].map((v, i) => (
              <td key={i} style={cell}>{v ?? ""}</td>
            ))}
          </tr>
        </tbody>
      </table>
      <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 8 }}>
        <thead>
          <tr>
            {["LINE", "QTY.", "UNIT MEASURE", "PART NO.", "DESCRIPTION", "UNIT PRICE", "EXTENDED"].map((h) => <td key={h} style={head}>{h}</td>)}
          </tr>
        </thead>
        <tbody>
          {po.lines.map((l) => (
            <tr key={l.id}>
              <td style={cell}>{l.lineNo}</td>
              <td style={{ ...cell, textAlign: "right" }}>{Number(l.qty)}</td>
              <td style={cell}>{l.uom}</td>
              <td style={cell}>{l.partNo}</td>
              <td style={cell}>{l.description}</td>
              <td style={{ ...cell, textAlign: "right" }}>{usd(l.unitPrice)}</td>
              <td style={{ ...cell, textAlign: "right" }}>{usd(l.extended)}</td>
            </tr>
          ))}
          <tr>
            <td style={{ ...cell, fontWeight: 700 }} colSpan={6}>TOTAL</td>
            <td style={{ ...cell, textAlign: "right", fontWeight: 700 }}>{usd(po.total)}</td>
          </tr>
        </tbody>
      </table>
      <p style={{ whiteSpace: "pre-wrap" }}><strong>Notes:</strong> {po.justification}</p>
      {po.attachments.length > 0 && (
        <p><strong>Attachments:</strong> {po.attachments.map((x) => x.fileName).join(", ")}</p>
      )}
      <div className="row">
        <div>
          <div style={{ fontSize: 10, fontWeight: 700 }}>SHIP TO</div>
          <div style={{ whiteSpace: "pre-wrap" }}>{po.site.address}</div>
        </div>
        <div>
          <div style={{ fontSize: 10, fontWeight: 700 }}>APPROVED BY (electronic, per DOA v{po.doaVersion.versionNo})</div>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <tbody>
              {po.steps.filter((s) => s.status !== "SKIPPED" && !(s.revision > 0 && s.status !== "APPROVED")).map((s) => (
                <tr key={s.id}>
                  <td style={cell}>{roleLabel(s.role)}{s.revision > 0 ? ` (rev ${s.revision})` : ""}</td>
                  <td style={cell}>
                    {s.actedBy ? (
                      <>
                        {s.status === "APPROVED" ? "" : `${s.status}: `}{s.actedBy.name}
                        {s.onBehalfOf && ` for ${s.onBehalfOf.name}`}<br />
                        <span style={{ fontSize: 10 }}>{dt(s.actedAt)}</span>
                      </>
                    ) : (
                      <span className="muted">{s.status}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

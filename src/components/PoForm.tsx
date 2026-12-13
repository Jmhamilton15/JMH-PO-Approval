"use client";

import { startTransition, useActionState, useMemo, useState } from "react";
import { submitPoAction } from "@/app/actions";
import { computeRoute, DoaConfig, ROLE_LABELS } from "@/lib/doa";
import { codeLabel, findCode, SiteCodeRow } from "@/lib/site-codes";

interface Props {
  defaultSiteId?: string;
  sites: { id: string; code: string; name: string }[];
  vendors: { id: string; label: string; isIntercompany: boolean }[];
  config: DoaConfig;
  /** Each site's GL account and cost center lists, by site id. Missing or empty means free text. */
  codes: Record<string, { GL: SiteCodeRow[]; CC: SiteCodeRow[] }>;
  /** Values copied from an earlier PO ("Buy again"). */
  initial?: Initial;
}

export interface Initial {
  copiedFrom: { id: string; ref: string };
  siteId: string;
  vendorId: string;
  spendType: "DIRECT" | "INDIRECT";
  isLegal: boolean;
  confidential: boolean;
  glAccount: string;
  costCenter: string;
  projectCode: string;
  fobPoint: string;
  freightTerms: string;
  paymentTerms: string;
  shipVia: string;
  lastJustification: string;
  lines: { qty: string; uom: string; partNo: string; description: string; unitPrice: string }[];
}

type Line = { qty: string; uom: string; partNo: string; description: string; unitPrice: string };
const blank: Line = { qty: "1", uom: "EA", partNo: "", description: "", unitPrice: "" };
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

export default function PoForm({ defaultSiteId, sites, vendors, config, codes, initial }: Props) {
  const [state, action, pending] = useActionState(submitPoAction, undefined);
  const [siteId, setSiteId] = useState(initial?.siteId ?? defaultSiteId ?? "");
  const [vendorId, setVendorId] = useState(initial?.vendorId ?? "");
  const [spendType, setSpendType] = useState<"" | "DIRECT" | "INDIRECT">(initial?.spendType ?? "");
  const [isLegal, setIsLegal] = useState(initial?.isLegal ?? false);
  const [confidential, setConfidential] = useState(initial?.confidential ?? false);
  const [lines, setLines] = useState<Line[]>(initial?.lines.length ? initial.lines : [{ ...blank }]);

  const ext = (l: Line) => Math.round((Number(l.qty) || 0) * (Number(l.unitPrice) || 0) * 100) / 100;
  const total = lines.reduce((s, l) => s + ext(l), 0);
  const site = sites.find((s) => s.id === siteId);
  const vendor = vendors.find((v) => v.id === vendorId);

  const route = useMemo(
    () =>
      site && spendType
        ? computeRoute(config, {
            spendType,
            amount: total,
            siteCode: site.code,
            isIntercompany: !!vendor?.isIntercompany,
            isLegal,
          })
        : [],
    [config, site, spendType, isLegal, vendor, total],
  );

  const setLine = (i: number, k: keyof Line, v: string) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));

  return (
    // Submitted by hand so React does not clear the fields when the server sends back an error.
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
    >
      {state?.error && <div className="error">{state.error}</div>}
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />
      {initial && <input type="hidden" name="copiedFromId" value={initial.copiedFrom.id} />}
      <div className="card">
        <h2>Header</h2>
        <div className="row">
          <label>Site
            <select name="siteId" value={siteId} onChange={(e) => setSiteId(e.target.value)} required>
              <option value="">Choose…</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
            </select>
          </label>
          <label>Vendor
            <select name="vendorId" value={vendorId} onChange={(e) => setVendorId(e.target.value)} required>
              <option value="">Choose…</option>
              {vendors.map((v) => <option key={v.id} value={v.id}>{v.label}{v.isIntercompany ? " (intercompany)" : ""}</option>)}
              <option value="NEW">+ New vendor (not set up yet)</option>
            </select>
            {vendorId === "NEW" && (
              <input name="newVendorName" placeholder="New vendor name" required style={{ marginTop: 6 }} />
            )}
          </label>
          <label>Type of purchase
            <select name="spendType" value={spendType} onChange={(e) => setSpendType(e.target.value as "" | "DIRECT" | "INDIRECT")} required>
              <option value="">Choose…</option>
              <option value="DIRECT">Direct material (goes into product we sell)</option>
              <option value="INDIRECT">Indirect (supplies, services, repairs, other)</option>
            </select>
            <span className="check">
              <input type="checkbox" name="isLegal" checked={isLegal} onChange={(e) => { setIsLegal(e.target.checked); if (e.target.checked) setConfidential(true); }} /> Legal services (also needs FT Legal)
            </span>
          </label>
        </div>
        <p className="muted" style={{ marginTop: 0 }}>The type of purchase decides which DOA applies. The first approver confirms it or changes it.</p>
        <label className="check confidential">
          <input type="checkbox" name="confidential" checked={confidential} onChange={(e) => setConfidential(e.target.checked)} />
          <span><strong>Confidential</strong> <span className="muted">Only you, the approvers on this PO, their delegates and DOA Administrators can see it. Use for legal matters, personnel-related services or anything sensitive.</span></span>
        </label>
        <div className="row">
          <CodeField label="GL account" name="glAccount" list={codes[siteId]?.GL} initial={initial?.glAccount} siteId={siteId} placeholder="As used at your site" />
          <CodeField label="Cost center" name="costCenter" list={codes[siteId]?.CC} initial={initial?.costCenter} siteId={siteId} />
          <label>Project code {spendType === "DIRECT" ? "(same vendor + project are combined for approval)" : "(optional)"}<input name="projectCode" defaultValue={initial?.projectCode} /></label>
          <label>Material required by<input type="date" name="neededBy" /></label>
        </div>
        <div className="row">
          <label>F.O.B. point<input name="fobPoint" defaultValue={initial?.fobPoint} /></label>
          <label>Freight terms<input name="freightTerms" defaultValue={initial?.freightTerms} /></label>
          <label>Payment terms<input name="paymentTerms" defaultValue={initial?.paymentTerms} /></label>
          <label>Ship via<input name="shipVia" defaultValue={initial?.shipVia} /></label>
          <label>Quotation no. and date<input name="quoteRef" /></label>
        </div>
        <label>Business justification
          <textarea name="justification" required placeholder={initial ? `Last time: ${initial.lastJustification}` : undefined} />
        </label>
      </div>

      <div className="card">
        <h2>Lines</h2>
        <table className="grid stack">
          <thead>
            <tr><th>Qty</th><th>Unit</th><th>Part no.</th><th>Description</th><th className="num">Unit price</th><th className="num">Extended</th><th></th></tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td data-label="Qty" style={{ width: 80 }}><input type="number" step="any" min="0" value={l.qty} onChange={(e) => setLine(i, "qty", e.target.value)} /></td>
                <td data-label="Unit" style={{ width: 70 }}><input value={l.uom} onChange={(e) => setLine(i, "uom", e.target.value)} /></td>
                <td data-label="Part no." style={{ width: 120 }}><input value={l.partNo} onChange={(e) => setLine(i, "partNo", e.target.value)} /></td>
                <td data-label="Description"><input value={l.description} onChange={(e) => setLine(i, "description", e.target.value)} /></td>
                <td data-label="Unit price" style={{ width: 120 }}><input type="number" step="any" min="0" value={l.unitPrice} onChange={(e) => setLine(i, "unitPrice", e.target.value)} /></td>
                <td className="num" data-label="Extended" style={{ width: 120 }}>{money(ext(l))}</td>
                <td style={{ width: 40 }}>{lines.length > 1 && <button type="button" className="secondary" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>×</button>}</td>
              </tr>
            ))}
            <tr className="total"><td colSpan={5}>Total commitment</td><td className="num">{money(total)}</td><td></td></tr>
          </tbody>
        </table>
        <p><button type="button" className="secondary" onClick={() => setLines((ls) => [...ls, { ...blank }])}>Add line</button></p>
      </div>

      <div className="card">
        <h2>Attachments</h2>
        <label>Quotes, specs or other support (up to 5 files, 10 MB each)
          <input type="file" name="files" multiple accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.tif,.tiff,.doc,.docx,.xls,.xlsx,.csv,.txt,.msg,.eml,.ppt,.pptx" />
        </label>
        <p className="muted">Files can't be changed or deleted once submitted. They become part of the approval record.</p>
      </div>

      <div className="card">
        <h2>Approval route preview</h2>
        {route.length ? (
          <ol>
            {route.map((s) => <li key={s.role}>{ROLE_LABELS[s.role]} <span className="muted">– {s.reason}</span></li>)}
          </ol>
        ) : (
          <p className="muted">Choose a site and the type of purchase to see who must approve.</p>
        )}
        <p className="muted">
          The final route is set when you submit, using the active DOA. For direct material, other open POs to the same
          vendor and project are added to the amount.
        </p>
      </div>
      {state?.split && (
        <div className="card" style={{ borderColor: "#dc2626" }}>
          <h2 style={{ color: "#991b1b" }}>Possible split purchase</h2>
          <p>
            In the last 30 days this vendor also has {state.split.others.map((o) => `${o.reqNumber} (${money(o.total)})`).join(", ")} at this site.
            Together that is {money(state.split.combinedAmount)}, which would need {ROLE_LABELS[state.split.combinedFinalRole]} instead of{" "}
            {ROLE_LABELS[state.split.aloneFinalRole]}.
          </p>
          <label>Why are these separate purchases? (required, shown to every approver)
            <textarea name="splitReason" required />
          </label>
        </div>
      )}
      <button type="submit" disabled={pending}>{pending ? "Submitting…" : "Submit for approval"}</button>
    </form>
  );
}

/** A pick list when the site has loaded one, otherwise free text. */
function CodeField({ label, name, list, initial, siteId, placeholder }: {
  label: string; name: string; list?: SiteCodeRow[]; initial?: string; siteId: string; placeholder?: string;
}) {
  if (!list?.length)
    return <label>{label}<input key={siteId} name={name} required placeholder={placeholder} defaultValue={initial} /></label>;
  // "Buy again" keeps the old value only if it is still on the site's list.
  const hit = initial ? findCode(list, initial) : null;
  return (
    <label>{label}
      <select key={siteId} name={name} required defaultValue={hit ? codeLabel(hit) : ""}>
        <option value="">Choose from the site list…</option>
        {list.map((r) => <option key={r.code} value={codeLabel(r)}>{codeLabel(r)}</option>)}
      </select>
    </label>
  );
}

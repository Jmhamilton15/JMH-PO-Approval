"use client";

import { startTransition, useActionState, useMemo, useState } from "react";
import { requestChangeAction } from "@/app/actions";
import { isPureReduction, linesTotal } from "@/lib/change";
import { computeRoute, DoaConfig, ROLE_LABELS, SpendType } from "@/lib/doa";

type Line = { qty: string; uom: string; partNo: string; description: string; unitPrice: string };
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const num = (l: Line) => ({ qty: Number(l.qty) || 0, uom: l.uom, partNo: l.partNo, description: l.description, unitPrice: Number(l.unitPrice) || 0 });

export default function ChangeForm(props: {
  poId: string;
  lines: Line[];
  oldTotal: number;
  spendType: SpendType;
  siteCode: string;
  isIntercompany: boolean;
  isLegal: boolean;
  config: DoaConfig;
}) {
  const [state, action, pending] = useActionState(requestChangeAction, undefined);
  const [lines, setLines] = useState<Line[]>(props.lines);
  const setLine = (i: number, k: keyof Line, v: string) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const after = lines.map(num);
  const total = linesTotal(after);
  const reduction = isPureReduction(props.lines.map(num), after);
  const route = useMemo(
    () => computeRoute(props.config, { spendType: props.spendType, amount: total, siteCode: props.siteCode, isIntercompany: props.isIntercompany, isLegal: props.isLegal }),
    [props, total],
  );
  const diff = total - props.oldTotal;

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
      <input type="hidden" name="poId" value={props.poId} />
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />
      <div className="card">
        <h2>Revised lines</h2>
        <table className="grid stack">
          <thead><tr><th>Qty</th><th>Unit</th><th>Part no.</th><th>Description</th><th className="num">Unit price</th><th className="num">Extended</th><th></th></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td data-label="Qty" style={{ width: 80 }}><input type="number" step="any" min="0" value={l.qty} onChange={(e) => setLine(i, "qty", e.target.value)} /></td>
                <td data-label="Unit" style={{ width: 70 }}><input value={l.uom} onChange={(e) => setLine(i, "uom", e.target.value)} /></td>
                <td data-label="Part no." style={{ width: 120 }}><input value={l.partNo} onChange={(e) => setLine(i, "partNo", e.target.value)} /></td>
                <td data-label="Description"><input value={l.description} onChange={(e) => setLine(i, "description", e.target.value)} /></td>
                <td data-label="Unit price" style={{ width: 120 }}><input type="number" step="any" min="0" value={l.unitPrice} onChange={(e) => setLine(i, "unitPrice", e.target.value)} /></td>
                <td className="num" data-label="Extended" style={{ width: 120 }}>{money(num(l).qty * num(l).unitPrice)}</td>
                <td style={{ width: 40 }}>{lines.length > 1 && <button type="button" className="secondary" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>×</button>}</td>
              </tr>
            ))}
            <tr><td colSpan={5}>Approved total</td><td className="num">{money(props.oldTotal)}</td><td></td></tr>
            <tr className="total"><td colSpan={5}>Revised total ({diff >= 0 ? "+" : ""}{money(diff)})</td><td className="num">{money(total)}</td><td></td></tr>
          </tbody>
        </table>
        <p><button type="button" className="secondary" onClick={() => setLines((ls) => [...ls, { qty: "1", uom: "EA", partNo: "", description: "", unitPrice: "" }])}>Add line</button></p>
      </div>
      <div className="card">
        <h2>What happens next</h2>
        {reduction ? (
          <div className="ok">This only lowers quantities or removes lines at the approved prices, so it applies immediately and is logged.</div>
        ) : (
          <>
            <p>This change goes back for approval at the revised total. The PO keeps its approved terms until then.</p>
            <ol>{route.map((s) => <li key={s.role}>{ROLE_LABELS[s.role]}</li>)}</ol>
            {props.spendType === "DIRECT" && <p className="muted">Other open POs to the same vendor and project are added to the amount when you submit.</p>}
          </>
        )}
        <label>Reason for the change (required)<textarea name="reason" required /></label>
        <label>Supporting files, such as a revised quote (optional)
          <input type="file" name="files" multiple accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.tif,.tiff,.doc,.docx,.xls,.xlsx,.csv,.txt,.msg,.eml,.ppt,.pptx" />
        </label>
      </div>
      <button type="submit" disabled={pending}>{pending ? "Submitting…" : reduction ? "Apply reduction" : "Submit change for approval"}</button>
    </form>
  );
}

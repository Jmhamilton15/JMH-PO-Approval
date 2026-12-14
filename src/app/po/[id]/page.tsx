import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { dOnly, dt, fmtData, STATUS_CLASS, usd } from "@/lib/format";
import { canRequestChange, decisionFor, eligibleApprovers, needsClassificationCheck, relatedDirectPos, roleLabel } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import { userCanViewPo } from "@/lib/access";
import type { SplitCheck } from "@/lib/split";
import { REVIEWER_ROLE } from "@/lib/doa";
import { actAction, addAttachmentsAction, answerInfoAction, cancelAction, reclassifyAction, requestInfoAction, withdrawChangeAction } from "@/app/actions";

export default async function PoPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { id } = await params;
  const { ok, error } = await searchParams;
  const me = await requireUser();
  if (!(await userCanViewPo(me, id))) notFound();
  const po = await prisma.purchaseOrder.findUnique({
    where: { id },
    include: {
      site: true, vendor: true, requester: true, doaVersion: true, classificationConfirmedBy: true,
      lines: { orderBy: { lineNo: "asc" } },
      steps: { orderBy: { seq: "asc" }, include: { actedBy: true, onBehalfOf: true } },
    },
  });
  if (!po) notFound();
  const attachments = await prisma.attachment.findMany({
    where: { poId: po.id },
    orderBy: { uploadedAt: "asc" },
    select: { id: true, fileName: true, size: true, sha256: true, uploadedAt: true, uploadedBy: { select: { name: true } } },
  });
  const [{ step: openStep, decision }, eligible, related, events] = await Promise.all([
    decisionFor(me.id, po.id),
    eligibleApprovers(po.id),
    po.spendType === "DIRECT" ? relatedDirectPos(prisma, { siteId: po.siteId, vendorId: po.vendorId, projectCode: po.projectCode, excludeId: po.id }) : [],
    prisma.auditEvent.findMany({ where: { entity: "PurchaseOrder", entityId: po.id }, orderBy: { id: "asc" } }),
  ]);
  const aggregated = Number(po.routingAmount) !== Number(po.total);
  const changes = await prisma.changeOrder.findMany({ where: { poId: po.id }, orderBy: { revision: "asc" }, include: { requester: true } });
  const pendingChange = changes.find((c) => c.status === "PENDING");
  const mayChange = !pendingChange && (await canRequestChange(me.id, po));
  const revisions = [...new Set(po.steps.map((s) => s.revision))];
  const copiedFrom = po.copiedFromId ? await prisma.purchaseOrder.findUnique({ where: { id: po.copiedFromId }, select: { id: true, reqNumber: true, poNumber: true } }) : null;
  const questions = await prisma.infoRequest.findMany({
    where: { poId: po.id }, orderBy: { askedAt: "asc" }, include: { askedBy: true, answeredBy: true, step: true },
  });
  const openQ = questions.find((q) => !q.answeredAt && q.step.status === "PENDING");
  const answerer = openQ ? (openQ.step.revision ? changes.find((c) => c.revision === openQ.step.revision)?.requester ?? po.requester : po.requester) : null;
  const typeName = (t: string, legal: boolean) => `${t === "DIRECT" ? "Direct material" : "Indirect"}${legal ? " (legal)" : ""}`;
  const checkClass = needsClassificationCheck(po, openStep);
  const isReview = openStep?.role === REVIEWER_ROLE;
  const requestedAs = typeName(po.requestedSpendType, po.requestedLegal);

  return (
    <>
      {ok && <div className="ok">{ok}</div>}
      {error && <div className="error">{error}</div>}
      <h1>
        {po.reqNumber} {po.poNumber && <>· {po.poNumber}</>} {po.revision > 0 && <>rev {po.revision}</>}{" "}
        <span className={STATUS_CLASS[po.status]}>{po.status}</span>
        {pendingChange && <> <span className="tag amber">CHANGE PENDING</span></>}
        {po.newVendor && <> <span className="tag red">NEW VENDOR</span></>}
        {po.confidential && <> <span className="tag conf" title="Only the requester, approvers on this PO, their delegates and DOA Administrators can see it">CONFIDENTIAL</span></>}
      </h1>
      {openQ && answerer && (
        <div className="card ask">
          <h2>{answerer.id === me.id ? "A question for you" : `Waiting on ${answerer.name} to answer`}</h2>
          <p><strong>{openQ.askedBy.name}</strong> ({roleLabel(openQ.step.role)}) asked on {dt(openQ.askedAt)}:</p>
          <blockquote>{openQ.question}</blockquote>
          {answerer.id === me.id ? (
            <form action={answerInfoAction} className="noprint">
              <input type="hidden" name="poId" value={po.id} />
              <label>Your answer<textarea name="answer" required /></label>
              <label>Add files if they help (optional, can&apos;t be removed later)
                <input type="file" name="files" multiple accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.tif,.tiff,.doc,.docx,.xls,.xlsx,.csv,.txt,.msg,.eml,.ppt,.pptx" />
              </label>
              <button>Send answer</button>
              <p className="muted" style={{ marginBottom: 0 }}>Approval is paused until you answer. To change the lines or amount, withdraw this requisition and raise a new one.</p>
            </form>
          ) : (
            <p className="muted" style={{ marginBottom: 0 }}>Approval is paused, and reminders stop until the answer comes in.</p>
          )}
        </div>
      )}
      {po.newVendor && (
        <div className="note">
          <strong>New vendor.</strong> {po.vendor.name} was not set up in the vendor master when this PO was raised.
          Vendor approval and setup happen outside this app; confirm it is complete before the PO is issued.
        </div>
      )}
      {po.splitFlagged && (() => {
        const d = po.splitDetail as unknown as SplitCheck;
        return (
          <div className="error">
            <strong>Possible split purchase.</strong> Same vendor in the last 30 days: {d.others.map((o) => `${o.reqNumber} (${usd(o.total)})`).join(", ")}.
            Combined {usd(d.combinedAmount)} would need {roleLabel(d.combinedFinalRole)}; this PO alone needs {roleLabel(d.aloneFinalRole)}.
            <div>Requester&apos;s explanation: “{po.splitReason}”</div>
          </div>
        );
      })()}
      {pendingChange && (
        <div className="note">
          Change order rev {pendingChange.revision} from {pendingChange.requester.name} ({usd(pendingChange.oldTotal)} → {usd(pendingChange.newTotal)})
          is waiting for approval: “{pendingChange.reason}”. The PO stays at its approved terms until the change is approved.
        </div>
      )}
      <div className="row">
        <div className="card">
          <h2>Details</h2>
          <dl className="kv">
            <dt>Site</dt><dd>{po.site.code} {po.site.name}</dd>
            <dt>Vendor</dt><dd>{po.vendor.isNew ? "" : po.vendor.number} {po.vendor.name} {po.isIntercompany && <span className="tag blue">Intercompany</span>}</dd>
            <dt>GL account</dt><dd>{po.glAccount}</dd>
            <dt>Spend type</dt>
            <dd>
              {po.spendType === "DIRECT" ? "Direct material" : "Indirect"} {po.isLegal && <span className="tag blue">Legal</span>}{" "}
              {po.classificationChanged && <span className="tag amber">Reclassified</span>}
              <div className="muted">
                {po.classificationChanged && <>Requester chose {requestedAs}. </>}
                {po.classificationConfirmedBy
                  ? <>{po.classificationChanged ? "Changed" : "Confirmed"} by {po.classificationConfirmedBy.name} · {dt(po.classificationConfirmedAt)}</>
                  : po.status === "PENDING" ? "Chosen by requester; waiting for the first approver to confirm." : "Not confirmed."}
              </div>
            </dd>
            <dt>Cost center</dt><dd>{po.costCenter}</dd>
            <dt>Project</dt><dd>{po.projectCode ?? "—"}</dd>
            <dt>Requester</dt><dd>{po.requester.name}</dd>
            <dt>Submitted</dt><dd>{dt(po.submittedAt)}</dd>
            <dt>Needed by</dt><dd>{dOnly(po.neededBy) || "—"}</dd>
            <dt>Terms</dt><dd>{[po.paymentTerms, po.freightTerms, po.fobPoint && `FOB ${po.fobPoint}`].filter(Boolean).join(" · ") || "—"}</dd>
            <dt>Quote</dt><dd>{po.quoteRef ?? "—"}</dd>
            <dt>DOA version</dt><dd>v{po.doaVersion.versionNo}</dd>
            {copiedFrom && <><dt>Copied from</dt><dd><Link href={`/po/${copiedFrom.id}`}>{copiedFrom.poNumber ?? copiedFrom.reqNumber}</Link></dd></>}
          </dl>
          <p><strong>Justification:</strong> {po.justification}</p>
          <div className="actions noprint">
            <Link className="btn" href={`/po/new?from=${po.id}`}>{po.status === "APPROVED" ? "Buy again" : "Copy to a new requisition"}</Link>
            <Link className="btn secondary" href={`/po/${po.id}/print`}>Printable PO</Link>
            {mayChange && <Link className="btn secondary" href={`/po/${po.id}/change`}>Change this PO</Link>}
            {pendingChange && pendingChange.requesterId === me.id && (
              <form action={withdrawChangeAction}><input type="hidden" name="poId" value={po.id} /><button className="secondary">Withdraw change</button></form>
            )}
            <a className="btn secondary" href={`/po/${po.id}/csv`}>CSV</a>
          </div>
        </div>
        <div className="card">
          <h2>Approval route</h2>
          {aggregated && (
            <div className="note">
              Routed on {usd(po.routingAmount)}: this PO plus other open POs to the same vendor for project {po.projectCode}
              {related.length > 0 && <> ({related.map((r) => r.reqNumber).join(", ")})</>}.
            </div>
          )}
          {revisions.map((rev) => (
          <div key={rev}>
          {revisions.length > 1 && <h3 style={{ margin: "10px 0 4px" }}>{rev === 0 ? "Original approval" : `Change order rev ${rev}`}</h3>}
          <ol className="route">
            {po.steps.filter((s) => s.revision === rev).map((s) => (
              <li key={s.id} className={s.status}>
                <span className="seq">{s.seq}</span>
                <div>
                  <strong>{roleLabel(s.role)}</strong> <span className={STATUS_CLASS[s.status]}>{s.status}</span>
                  <div className="muted">{s.reason}</div>
                  {s.actedBy && (
                    <div>
                      {s.status === "APPROVED" ? "Approved" : s.status === "REVIEWED" ? "Reviewed (passed on)" : s.status === "SKIPPED" ? "Set aside" : "Rejected"} by {s.actedBy.name}
                      {s.onBehalfOf && <> on behalf of {s.onBehalfOf.name} (delegation)</>} · {dt(s.actedAt)}
                      {s.comment && <div className="muted">“{s.comment}”</div>}
                    </div>
                  )}
                  {!s.actedBy && s.comment && <div className="muted">{s.comment}</div>}
                  {s.status === "PENDING" && openQ && <div><span className="tag amber">Paused for a question</span></div>}
                  {s.status === "PENDING" && !openQ && (
                    <div className="muted">
                      {s.role === REVIEWER_ROLE ? "Can review now" : "Can approve now"}: {eligible.length ? eligible.map((e) => (e.via ? `${e.name} (for ${e.via})` : e.name)).join(", ") : "nobody eligible; assign this role or a delegate"}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>
          </div>
          ))}
          {decision.ok ? (
            <>
            {checkClass && (
              <div className="note noprint" style={{ marginTop: 12 }}>
                <strong>Check the classification.</strong> The requester chose <strong>{typeName(po.spendType, po.isLegal)}</strong>,
                which decides which DOA applies. Approving confirms it. If it&apos;s wrong, change it below and the PO re-routes.
              </div>
            )}
            {isReview && (
              <div className="note noprint" style={{ marginTop: 12 }}>
                <strong>You&apos;re the extra reviewer.</strong> You can&apos;t approve or reject this PO, because it isn&apos;t a DOA approval.
                If you have a concern, send it back with a question and it waits with you until the requester answers.
                Otherwise pass it on to the next approver.
              </div>
            )}
            {isReview ? (
              <form className="noprint" style={{ marginTop: 12 }}>
                <input type="hidden" name="poId" value={po.id} />
                <label>Comment for the approvers (optional)<textarea name="comment" /></label>
                <div className="actions">
                  <button formAction={actAction.bind(null, "APPROVE")}>Pass it on{decision.onBehalfOfId ? " (as delegate)" : ""}</button>
                </div>
              </form>
            ) : (
            <form className="noprint" style={{ marginTop: 12 }}>
              <input type="hidden" name="poId" value={po.id} />
              <label>Comment (required to reject)<textarea name="comment" /></label>
              <div className="actions">
                <button formAction={actAction.bind(null, "APPROVE")}>
                  {checkClass ? `Confirm ${po.spendType === "DIRECT" ? "direct" : "indirect"} and approve` : "Approve"}{decision.onBehalfOfId ? " (as delegate)" : ""}
                </button>
                <button formAction={actAction.bind(null, "REJECT")} className="danger">Reject</button>
              </div>
            </form>
            )}
            <details className="noprint" style={{ marginTop: 12 }} open={isReview}>
              <summary>Need more information? Send it back with a question</summary>
              <form action={requestInfoAction} style={{ marginTop: 8 }}>
                <input type="hidden" name="poId" value={po.id} />
                <label>Question for {(pendingChange?.requester ?? po.requester).name}<textarea name="question" required placeholder="e.g. Which quote is this based on? Why this vendor?" /></label>
                <button className="secondary">Send back with question</button>
                <p className="muted" style={{ marginBottom: 0 }}>The PO pauses with you. When they answer, it comes straight back to this step.</p>
              </form>
            </details>
            {checkClass && (
              <details className="noprint" style={{ marginTop: 12 }}>
                <summary>Wrong classification? Change it</summary>
                <form action={reclassifyAction} style={{ marginTop: 8 }}>
                  <input type="hidden" name="poId" value={po.id} />
                  <label>Type of purchase
                    <select name="newSpendType" defaultValue={po.spendType === "DIRECT" ? "INDIRECT" : "DIRECT"}>
                      <option value="DIRECT">Direct material</option>
                      <option value="INDIRECT">Indirect</option>
                    </select>
                    <span className="check"><input type="checkbox" name="newIsLegal" defaultChecked={po.isLegal} /> Legal services (also needs FT Legal)</span>
                  </label>
                  <label>Why (required, kept in the audit trail)<textarea name="comment" required /></label>
                  <button className="secondary">Change and re-route</button>
                </form>
              </details>
            )}
            </>
          ) : (
            (po.status === "PENDING" || pendingChange) && <p className="muted">You can't act on this step: {decision.reason}.</p>
          )}
          {po.status === "PENDING" && po.requesterId === me.id && (
            <form action={cancelAction} className="noprint" style={{ marginTop: 12 }}>
              <input type="hidden" name="poId" value={po.id} />
              <input type="hidden" name="reason" value="Withdrawn by requester" />
              <button className="secondary">Withdraw requisition</button>
            </form>
          )}
        </div>
      </div>
      <div className="card">
        <h2>Lines</h2>
        <table className="grid stack">
          <thead><tr><th>Line</th><th className="num">Qty</th><th>Unit</th><th>Part no.</th><th>Description</th><th className="num">Unit price</th><th className="num">Extended</th></tr></thead>
          <tbody>
            {po.lines.map((l) => (
              <tr key={l.id}>
                <td data-label="Line">{l.lineNo}</td><td className="num" data-label="Qty">{Number(l.qty)}</td><td data-label="Unit">{l.uom}</td><td data-label="Part no.">{l.partNo}</td><td data-label="Description">{l.description}</td>
                <td className="num" data-label="Unit price">{usd(l.unitPrice)}</td><td className="num" data-label="Extended">{usd(l.extended)}</td>
              </tr>
            ))}
            <tr className="total"><td colSpan={6} data-label="">Total commitment</td><td className="num" data-label="">{usd(po.total)}</td></tr>
          </tbody>
        </table>
      </div>
      {changes.length > 0 && (
        <div className="card">
          <h2>Change orders</h2>
          <table className="grid">
            <thead><tr><th>Rev</th><th>Status</th><th>Raised by</th><th>Reason</th><th className="num">Before</th><th className="num">After</th><th>When</th></tr></thead>
            <tbody>
              {changes.map((c) => (
                <tr key={c.id}>
                  <td>{c.revision}</td>
                  <td><span className={STATUS_CLASS[c.status] ?? "tag gray"}>{c.status === "APPLIED" ? "APPLIED (reduction)" : c.status}</span></td>
                  <td>{c.requester.name}</td>
                  <td>{c.reason}</td>
                  <td className="num">{usd(c.oldTotal)}</td>
                  <td className="num">{usd(c.newTotal)}</td>
                  <td>{dt(c.submittedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {questions.length > 0 && (
        <div className="card">
          <h2>Questions and answers ({questions.length})</h2>
          <ol className="qa">
            {questions.map((q) => (
              <li key={q.id}>
                <div><strong>{q.askedBy.name}</strong> <span className="muted">· {roleLabel(q.step.role)} · {dt(q.askedAt)}</span></div>
                <div className="q">{q.question}</div>
                {q.answeredAt ? (
                  <div className="a"><strong>{q.answeredBy?.name}</strong> <span className="muted">· {dt(q.answeredAt)}</span><div>{q.answer}</div></div>
                ) : (
                  <div className="muted">{q.step.status === "PENDING" ? "Waiting for an answer" : "Not answered (the PO was closed)"}</div>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="card">
        <h2>Attachments ({attachments.length})</h2>
        {attachments.length ? (
          <table className="grid">
            <thead><tr><th>File</th><th className="num">Size</th><th>Added by</th><th>When</th><th>SHA-256</th></tr></thead>
            <tbody>
              {attachments.map((a) => (
                <tr key={a.id}>
                  <td><a href={`/po/${po.id}/attachments/${a.id}`}>{a.fileName}</a></td>
                  <td className="num">{a.size < 1024 * 1024 ? `${Math.max(1, Math.round(a.size / 1024))} KB` : `${(a.size / 1048576).toFixed(1)} MB`}</td>
                  <td>{a.uploadedBy.name}</td>
                  <td>{dt(a.uploadedAt)}</td>
                  <td><code className="hash">{a.sha256.slice(0, 12)}…</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No files attached.</p>
        )}
        {(po.status === "PENDING" || pendingChange) && (po.requesterId === me.id || pendingChange?.requesterId === me.id || decision.ok) && (
          <form action={addAttachmentsAction} className="noprint" style={{ marginTop: 12 }}>
            <input type="hidden" name="poId" value={po.id} />
            <label>Add files (up to 5, 10 MB each). Files can't be removed once added.
              <input type="file" name="files" multiple required accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.tif,.tiff,.doc,.docx,.xls,.xlsx,.csv,.txt,.msg,.eml,.ppt,.pptx" />
            </label>
            <button className="secondary">Upload</button>
          </form>
        )}
      </div>
      <div className="card">
        <h2>Audit history</h2>
        <table className="grid">
          <thead><tr><th>#</th><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr></thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id}>
                <td>{e.id}</td><td>{dt(e.at)}</td><td>{e.actor}</td><td>{e.action}</td>
                <td><span className="muted">{fmtData(e.data)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

import { prisma } from "@/lib/db";
import { dt } from "@/lib/format";
import { canRequestVendors, canReviewVendors } from "@/lib/vendor-service";
import { requireUser } from "@/lib/session";
import { blockVendorAction, reactivateVendorAction, requestVendorAction, reviewVendorAction } from "@/app/actions";

const TAG: Record<string, string> = { APPROVED: "tag green", PENDING: "tag amber", REJECTED: "tag red", BLOCKED: "tag red" };

export default async function Vendors({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const me = await requireUser();
  const reviewer = canReviewVendors(me);
  const requester = canRequestVendors(me);
  const vendors = await prisma.vendor.findMany({ orderBy: [{ status: "asc" }, { name: "asc" }], include: { requestedBy: true, reviewedBy: true } });
  const pending = vendors.filter((v) => v.status === "PENDING");
  return (
    <>
      {ok && <div className="ok">{ok}</div>}
      {error && <div className="error">{error}</div>}
      <h1>Vendors</h1>
      <div className="note">
        POs can only use approved vendors. Buyers request new vendors and the Vendor Master (AP) approves them; nobody can
        approve a vendor they requested. Blocking a vendor stops new POs straight away.
      </div>

      <div className="card">
        <h2>Waiting for approval ({pending.length})</h2>
        {pending.length ? (
          <table className="grid">
            <thead><tr><th>Number</th><th>Name</th><th>Details</th><th>Reason</th><th>Requested by</th><th></th></tr></thead>
            <tbody>
              {pending.map((v) => (
                <tr key={v.id}>
                  <td>{v.number}</td>
                  <td>{v.name}{v.isIntercompany && <> <span className="tag blue">Intercompany</span></>}</td>
                  <td className="muted">{[v.address, v.taxId && `Tax ID ${v.taxId}`].filter(Boolean).join(" · ") || "—"}</td>
                  <td>{v.requestReason}</td>
                  <td>{v.requestedBy?.name}<br /><span className="muted">{dt(v.requestedAt)}</span></td>
                  <td>
                    {reviewer && v.requestedById !== me.id ? (
                      <form>
                        <input type="hidden" name="id" value={v.id} />
                        <input name="note" placeholder="Note (required to reject)" />
                        <div className="actions" style={{ marginTop: 4 }}>
                          <button formAction={reviewVendorAction.bind(null, "approve")}>Approve</button>
                          <button formAction={reviewVendorAction.bind(null, "reject")} className="danger">Reject</button>
                        </div>
                      </form>
                    ) : (
                      <span className="muted">{reviewer ? "You requested this; someone else must approve" : "Vendor Master approves"}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No vendors are waiting.</p>
        )}
      </div>

      {requester && (
        <div className="card">
          <h2>Request a new vendor</h2>
          <form action={requestVendorAction}>
            <div className="row">
              <label>Vendor number<input name="number" required /></label>
              <label>Name<input name="name" required /></label>
              <label>Tax ID<input name="taxId" /></label>
            </div>
            <label>Address<input name="address" /></label>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" name="isIntercompany" style={{ width: "auto" }} /> Intercompany (another ITT entity)
            </label>
            <label>Why is this vendor needed?<textarea name="reason" required /></label>
            <button>Submit for approval</button>
          </form>
        </div>
      )}

      <div className="card">
        <h2>All vendors</h2>
        <table className="grid">
          <thead><tr><th>Number</th><th>Name</th><th>Status</th><th>Requested</th><th>Reviewed</th><th></th></tr></thead>
          <tbody>
            {vendors.map((v) => (
              <tr key={v.id}>
                <td>{v.number}</td>
                <td>{v.name}{v.isIntercompany && <> <span className="tag blue">Intercompany</span></>}</td>
                <td><span className={TAG[v.status]}>{v.status}</span>{v.statusNote && <div className="muted">{v.statusNote}</div>}</td>
                <td>{v.requestedBy ? <>{v.requestedBy.name}<br /><span className="muted">{dt(v.requestedAt)}</span></> : <span className="muted">Initial load</span>}</td>
                <td>{v.reviewedBy ? <>{v.reviewedBy.name}<br /><span className="muted">{dt(v.reviewedAt)}</span></> : "—"}</td>
                <td>
                  {reviewer && v.status === "APPROVED" && (
                    <form action={blockVendorAction} className="actions">
                      <input type="hidden" name="id" value={v.id} />
                      <input name="reason" placeholder="Reason" required style={{ width: 160 }} />
                      <button className="secondary">Block</button>
                    </form>
                  )}
                  {requester && ["BLOCKED", "REJECTED"].includes(v.status) && (
                    <form action={reactivateVendorAction} className="actions">
                      <input type="hidden" name="id" value={v.id} />
                      <input name="reason" placeholder="Reason" required style={{ width: 160 }} />
                      <button className="secondary">Request reactivation</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

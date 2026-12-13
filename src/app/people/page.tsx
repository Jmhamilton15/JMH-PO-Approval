import { prisma } from "@/lib/db";
import { BU_ROLES, ROLE_LABELS, SITE_ROLES } from "@/lib/doa";
import { dt } from "@/lib/format";
import { requireUser } from "@/lib/session";
import { addPersonAction, requestRoleChangeAction, reviewRoleChangeAction } from "@/app/actions";

const STATUS: Record<string, string> = { PENDING: "tag amber", APPLIED: "tag green", REJECTED: "tag red" };

export default async function People({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const me = await requireUser();
  const isAdmin = me.roles.some((r) => r.role === "DOA_ADMIN");
  const [users, sites, changes] = await Promise.all([
    prisma.user.findMany({ orderBy: { name: "asc" }, include: { roles: { include: { site: true } } } }),
    prisma.site.findMany({ orderBy: { code: "asc" } }),
    prisma.roleChange.findMany({ orderBy: { proposedAt: "desc" }, include: { user: true, site: true, proposedBy: true, reviewedBy: true } }),
  ]);
  const pending = changes.filter((c) => c.status === "PENDING");
  const roleText = (role: string, site?: { code: string } | null, bu?: string | null) =>
    `${ROLE_LABELS[role]}${site ? ` (${site.code})` : bu ? ` (${bu} BU)` : ""}`;
  const bus = [...new Set(sites.map((s) => s.bu).filter(Boolean))].sort();

  return (
    <>
      {ok && <div className="ok">{ok}</div>}
      {error && <div className="error">{error}</div>}
      <h1>People and roles</h1>
      <div className="note">
        Who can approve is a key SOX control. A DOA Administrator requests each role change, and it takes effect only
        after a different administrator approves it. Neither administrator can be the person whose access is changing.
      </div>

      <div className="card">
        <h2>Waiting for review ({pending.length})</h2>
        {pending.length ? (
          <table className="grid">
            <thead><tr><th>Change</th><th>Person</th><th>Role</th><th>Reason</th><th>Requested by</th><th></th></tr></thead>
            <tbody>
              {pending.map((c) => (
                <tr key={c.id}>
                  <td>{c.action === "GRANT" ? "Grant" : "Remove"}</td>
                  <td>{c.user.name}</td>
                  <td>{roleText(c.role, c.site, c.bu)}</td>
                  <td>{c.reason}</td>
                  <td>{c.proposedBy.name}<br /><span className="muted">{dt(c.proposedAt)}</span></td>
                  <td>
                    {isAdmin && c.proposedById !== me.id && c.userId !== me.id ? (
                      <form>
                        <input type="hidden" name="id" value={c.id} />
                        <input name="comment" placeholder="Comment (optional)" />
                        <div className="actions" style={{ marginTop: 4 }}>
                          <button formAction={reviewRoleChangeAction.bind(null, "approve")}>Approve</button>
                          <button formAction={reviewRoleChangeAction.bind(null, "reject")} className="danger">Reject</button>
                        </div>
                      </form>
                    ) : (
                      <span className="muted">{isAdmin ? "Needs a different administrator" : "DOA Administrators only"}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No role changes are waiting.</p>
        )}
      </div>

      {isAdmin && (
        <div className="row">
          <div className="card">
            <h2>Request a role change</h2>
            <form action={requestRoleChangeAction}>
              <label>Change
                <select name="changeType" defaultValue="GRANT">
                  <option value="GRANT">Grant role</option>
                  <option value="REVOKE">Remove role</option>
                </select>
              </label>
              <label>Person
                <select name="userId" required defaultValue="">
                  <option value="">Choose…</option>
                  {users.filter((u) => u.id !== me.id).map((u) => <option key={u.id} value={u.id}>{u.name}, {u.title}</option>)}
                </select>
              </label>
              <label>Role
                <select name="role" required defaultValue="">
                  <option value="">Choose…</option>
                  {Object.entries(ROLE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}{SITE_ROLES.includes(k) ? " (site role)" : BU_ROLES.includes(k) ? " (BU role)" : ""}</option>)}
                </select>
              </label>
              <label>Site (site roles only)
                <select name="siteId" defaultValue="">
                  <option value="">Not a site role</option>
                  {sites.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
                </select>
              </label>
              <label>Business unit (BU CFO and BU President only)
                <select name="bu" defaultValue="">
                  <option value="">Not a BU role</option>
                  {bus.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>
              <label>Reason<input name="reason" placeholder="New hire, role change, leaver…" required /></label>
              <button>Submit for review</button>
            </form>
          </div>
          <div className="card">
            <h2>Add a person</h2>
            <form action={addPersonAction}>
              <label>Name<input name="name" required /></label>
              <label>E-mail<input name="email" type="email" required /></label>
              <label>Job title<input name="title" /></label>
              <button>Add person</button>
            </form>
            <p className="muted">A new person has no approval rights until a role is granted and approved.</p>
          </div>
        </div>
      )}

      <div className="card">
        <h2>Current roles</h2>
        <table className="grid">
          <thead><tr><th>Name</th><th>Title</th><th>Roles</th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.name}</td>
                <td>{u.title}</td>
                <td>{u.roles.length ? u.roles.map((r) => roleText(r.role, r.site, r.bu)).join(", ") : <span className="muted">Requester only</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h2>Change history</h2>
        <table className="grid">
          <thead><tr><th>Status</th><th>Change</th><th>Person</th><th>Role</th><th>Reason</th><th>Requested</th><th>Reviewed</th></tr></thead>
          <tbody>
            {changes.map((c) => (
              <tr key={c.id}>
                <td><span className={STATUS[c.status]}>{c.status}</span></td>
                <td>{c.action === "GRANT" ? "Grant" : "Remove"}</td>
                <td>{c.user.name}</td>
                <td>{roleText(c.role, c.site, c.bu)}</td>
                <td>{c.reason}</td>
                <td>{c.proposedBy.name}<br /><span className="muted">{dt(c.proposedAt)}</span></td>
                <td>{c.reviewedBy?.name ?? "—"}{c.reviewComment && <div className="muted">“{c.reviewComment}”</div>}<br /><span className="muted">{dt(c.reviewedAt)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

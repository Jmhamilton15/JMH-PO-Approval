import { appToday } from "@/lib/sod";
import { prisma } from "@/lib/db";
import { delegationActive } from "@/lib/sod";
import { dOnly, dt } from "@/lib/format";
import { roleLabel } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import { createDelegationAction, revokeDelegationAction } from "@/app/actions";

export default async function Delegations({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const me = await requireUser();
  const [users, all] = await Promise.all([
    prisma.user.findMany({ where: { id: { not: me.id } }, orderBy: { name: "asc" } }),
    prisma.delegation.findMany({ orderBy: { createdAt: "desc" }, include: { delegator: { include: { roles: { include: { site: true } } } }, delegate: true } }),
  ]);
  const today = appToday();
  const approverRoles = me.roles.filter((r) => r.role !== "DOA_ADMIN" && r.role !== "SITE_MEMBER");
  return (
    <>
      {ok && <div className="ok">{ok}</div>}
      {error && <div className="error">{error}</div>}
      <h1>Delegations</h1>
      <div className="note">
        The DOA lets an approver who is away hand their authority to someone else for set dates. This record replaces the
        letter or e-mail. A delegate still cannot approve a PO they raised, or sign two levels of the same PO.
      </div>
      <div className="card">
        <h2>Delegate my approval authority</h2>
        {approverRoles.length ? (
          <form action={createDelegationAction}>
            <p className="muted">Covers your roles: {approverRoles.map((r) => roleLabel(r.role) + (r.site ? ` (${r.site.code})` : "")).join(", ")}</p>
            <div className="row">
              <label>Delegate
                <select name="delegateId" required defaultValue="">
                  <option value="">Choose…</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name}, {u.title}</option>)}
                </select>
              </label>
              <label>From<input type="date" name="startsOn" defaultValue={today} required /></label>
              <label>To (inclusive)<input type="date" name="endsOn" required /></label>
              <label>Reason<input name="reason" placeholder="Business travel, leave…" required /></label>
            </div>
            <button>Record delegation</button>
          </form>
        ) : (
          <p className="muted">You hold no approval role, so you have nothing to delegate.</p>
        )}
      </div>
      <div className="card">
        <h2>All delegations</h2>
        <table className="grid">
          <thead><tr><th>From</th><th>To</th><th>Dates</th><th>Reason</th><th>Status</th><th>Recorded</th><th></th></tr></thead>
          <tbody>
            {all.map((d) => {
              const active = delegationActive(d, new Date());
              return (
                <tr key={d.id}>
                  <td>{d.delegator.name}</td>
                  <td>{d.delegate.name}</td>
                  <td>{dOnly(d.startsOn)} – {dOnly(d.endsOn)}</td>
                  <td>{d.reason}</td>
                  <td>{d.revokedAt ? <span className="tag gray">Revoked</span> : active ? <span className="tag green">Active</span> : <span className="tag gray">Not in effect</span>}</td>
                  <td>{dt(d.createdAt)}</td>
                  <td>
                    {d.delegatorId === me.id && !d.revokedAt && (
                      <form action={revokeDelegationAction}><input type="hidden" name="id" value={d.id} /><button className="secondary">Revoke</button></form>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

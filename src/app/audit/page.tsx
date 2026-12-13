import { prisma } from "@/lib/db";
import { verifyChain } from "@/lib/audit";
import { dt, fmtData } from "@/lib/format";

export default async function AuditPage() {
  const [events, check] = await Promise.all([prisma.auditEvent.findMany({ orderBy: { id: "desc" }, take: 500 }), verifyChain()]);
  return (
    <>
      <h1>Audit trail</h1>
      {check.ok ? (
        <div className="ok">Hash chain verified: all {check.checked} events are intact and in order.</div>
      ) : (
        <div className="error">Hash chain broken at event #{check.brokenAt}. The audit history has been altered.</div>
      )}
      <div className="note">
        Every action is written here and cannot be edited or deleted: the database rejects updates and deletes, and each
        event's hash includes the previous event's hash, so any change to history is detected.
      </div>
      <div className="card">
        <table className="grid">
          <thead><tr><th>#</th><th>When</th><th>Who</th><th>Record</th><th>Action</th><th>Detail</th><th>Hash</th></tr></thead>
          <tbody>
            {events.map((e) => (
              <tr key={e.id}>
                <td>{e.id}</td><td>{dt(e.at)}</td><td>{e.actor}</td><td>{e.entity}</td><td>{e.action}</td>
                <td><span className="muted">{fmtData(e.data)}</span></td>
                <td><code className="hash">{e.hash.slice(0, 12)}…</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

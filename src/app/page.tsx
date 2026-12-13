import Link from "next/link";
import { prisma } from "@/lib/db";
import { dt, STATUS_CLASS, usd } from "@/lib/format";
import { decisionFor, roleLabel } from "@/lib/po-service";
import { requireUser } from "@/lib/session";

type Row = Awaited<ReturnType<typeof loadPos>>[number];

const loadPos = () =>
  prisma.purchaseOrder.findMany({
    orderBy: { submittedAt: "desc" },
    include: { vendor: true, site: true, requester: true, steps: { orderBy: { seq: "asc" } } },
  });

function PoTable({ rows, empty }: { rows: Row[]; empty: string }) {
  if (!rows.length) return <p className="muted">{empty}</p>;
  return (
    <table className="grid stack">
      <thead>
        <tr>
          <th>Requisition</th><th>PO</th><th>Site</th><th>Vendor</th><th>Type</th><th>Requester</th>
          <th className="num">Total</th><th>Status</th><th>Waiting on</th><th>Submitted</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => {
          const cur = p.steps.find((s) => s.status === "PENDING");
          return (
            <tr key={p.id}>
              <td data-label="Requisition"><Link href={`/po/${p.id}`}>{p.reqNumber}</Link></td>
              <td data-label="PO">{p.poNumber ?? ""}</td>
              <td data-label="Site">{p.site.code}</td>
              <td data-label="Vendor">{p.vendor.name}</td>
              <td data-label="Type">{p.spendType === "DIRECT" ? "Direct" : "Indirect"}{p.isIntercompany ? " (IC)" : ""}</td>
              <td data-label="Requester">{p.requester.name}</td>
              <td className="num" data-label="Total">{usd(p.total)}</td>
              <td data-label="Status"><span className={STATUS_CLASS[p.status]}>{p.status}</span>{p.splitFlagged && <> <span className="tag red">SPLIT?</span></>}{p.newVendor && <> <span className="tag red">NEW VENDOR</span></>}</td>
              <td data-label="Waiting on">{cur ? roleLabel(cur.role) : ""}</td>
              <td data-label="Submitted">{dt(p.submittedAt)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default async function Dashboard() {
  const me = await requireUser();
  const all = await loadPos();
  const mine = all.filter((p) => p.requesterId === me.id);
  const waiting: Row[] = [];
  for (const p of all.filter((p) => p.steps.some((s) => s.status === "PENDING"))) {
    const { decision } = await decisionFor(me.id, p.id);
    if (decision.ok) waiting.push(p);
  }
  return (
    <>
      <h1>Dashboard for {me.name}</h1>
      <p className="muted">{me.title}</p>
      <div className="card">
        <h2>Waiting on my approval ({waiting.length})</h2>
        <PoTable rows={waiting} empty="Nothing is waiting on you. Use the role switcher to see another approver's queue." />
      </div>
      <div className="card">
        <h2>My requisitions</h2>
        <PoTable rows={mine} empty="You have not raised any requisitions." />
        <p><Link className="btn" href="/po/new">New requisition</Link></p>
      </div>
      <div className="card">
        <h2>All requisitions</h2>
        <PoTable rows={all} empty="No requisitions yet." />
        <p><a className="btn secondary" href="/export">Download approved POs (CSV)</a></p>
      </div>
    </>
  );
}

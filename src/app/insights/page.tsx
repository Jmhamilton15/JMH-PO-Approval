import { viewerFor, visibleTo } from "@/lib/access";
import { requireUser } from "@/lib/session";
import Link from "next/link";
import { businessDaysBetween } from "@/lib/business-days";
import { prisma } from "@/lib/db";
import { ROLE_LABELS } from "@/lib/doa";
import { usd } from "@/lib/format";
import { ESCALATE_AFTER_DAYS, REMIND_AFTER_DAYS } from "@/lib/notify";

const hours = (ms: number) => ms / 3_600_000;
const fmtDur = (h: number) => (h < 24 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} d`);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function Bar({ value, max }: { value: number; max: number }) {
  return (
    <div style={{ background: "#e5e7eb", height: 10, borderRadius: 3, minWidth: 120 }}>
      <div style={{ background: "#1F4E78", height: 10, borderRadius: 3, width: `${max ? Math.max(2, (value / max) * 100) : 0}%` }} />
    </div>
  );
}

export default async function Insights({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const days = Math.min(365, Math.max(7, Number((await searchParams).days) || 90));
  const since = new Date(Date.now() - days * 86_400_000);
  const now = new Date();
  const pos = visibleTo(await viewerFor(await requireUser()), await prisma.purchaseOrder.findMany({
    include: { site: true, vendor: true, steps: { orderBy: { seq: "asc" }, include: { actedBy: true } }, changeOrders: true },
  }));

  // Open items: anything waiting on an approval step, with how long the current step has waited.
  const open = pos
    .map((p) => {
      const step = p.steps.find((s) => s.status === "PENDING");
      if (!step) return null;
      const prior = p.steps.filter((s) => s.revision === step.revision && s.seq < step.seq && s.actedAt).map((s) => s.actedAt!.getTime());
      const co = step.revision ? p.changeOrders.find((c) => c.revision === step.revision) : null;
      const since = new Date(prior.length ? Math.max(...prior) : (co?.submittedAt ?? p.submittedAt).getTime());
      return { p, step, waited: businessDaysBetween(since, now), total: Number(co ? co.newTotal : p.total) };
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => b.waited - a.waited);
  const buckets = [
    { label: `Under ${REMIND_AFTER_DAYS} days`, test: (d: number) => d < REMIND_AFTER_DAYS },
    { label: `${REMIND_AFTER_DAYS}–${ESCALATE_AFTER_DAYS - 1} days (reminded)`, test: (d: number) => d >= REMIND_AFTER_DAYS && d < ESCALATE_AFTER_DAYS },
    { label: `${ESCALATE_AFTER_DAYS}+ days (escalated)`, test: (d: number) => d >= ESCALATE_AFTER_DAYS },
  ].map((b) => {
    const xs = open.filter((o) => b.test(o.waited));
    return { ...b, count: xs.length, value: xs.reduce((s, o) => s + o.total, 0) };
  });

  // Cycle time: submission to final approval, for POs approved in the period.
  const approved = pos.filter((p) => p.status === "APPROVED" && p.closedAt && p.closedAt >= since);
  const cycle = approved.map((p) => {
    const last = p.steps.filter((s) => s.revision === 0 && s.actedAt).map((s) => s.actedAt!.getTime());
    return hours((last.length ? Math.max(...last) : p.closedAt!.getTime()) - p.submittedAt.getTime());
  });

  // Time each approver took from the step reaching them to their decision.
  const byApprover = new Map<string, { role: string; durations: number[] }>();
  for (const p of pos)
    for (const s of p.steps) {
      if (!s.actedAt || !s.actedBy || s.actedAt < since) continue;
      const prior = p.steps.filter((x) => x.revision === s.revision && x.seq < s.seq && x.actedAt).map((x) => x.actedAt!.getTime());
      const co = s.revision ? p.changeOrders.find((c) => c.revision === s.revision) : null;
      const start = prior.length ? Math.max(...prior) : (co?.submittedAt ?? p.submittedAt).getTime();
      const k = s.actedBy.name;
      const e = byApprover.get(k) ?? { role: ROLE_LABELS[s.role] ?? s.role, durations: [] };
      e.durations.push(hours(s.actedAt.getTime() - start));
      byApprover.set(k, e);
    }
  const approvers = [...byApprover.entries()].map(([name, e]) => ({ name, role: e.role, n: e.durations.length, avg: avg(e.durations), max: Math.max(...e.durations) })).sort((a, b) => b.avg - a.avg);
  const maxAvg = Math.max(0, ...approvers.map((a) => a.avg));

  const recent = pos.filter((p) => p.submittedAt >= since);
  const bySite = new Map<string, { n: number; value: number; direct: number; indirect: number }>();
  for (const p of recent.filter((p) => p.status === "APPROVED")) {
    const e = bySite.get(`${p.site.code} ${p.site.name}`) ?? { n: 0, value: 0, direct: 0, indirect: 0 };
    e.n++; e.value += Number(p.total); e[p.spendType === "DIRECT" ? "direct" : "indirect"] += Number(p.total);
    bySite.set(`${p.site.code} ${p.site.name}`, e);
  }
  const rejected = recent.filter((p) => p.status === "REJECTED").length;
  const decided = recent.filter((p) => ["APPROVED", "REJECTED"].includes(p.status)).length;

  const kpis = [
    { label: "Waiting for approval", value: String(open.length), sub: usd(open.reduce((s, o) => s + o.total, 0)) },
    { label: `Median time to approve (${days} days)`, value: approved.length ? fmtDur(median(cycle)) : "—", sub: `${approved.length} approved, average ${approved.length ? fmtDur(avg(cycle)) : "—"}` },
    { label: `Escalated (${ESCALATE_AFTER_DAYS}+ business days)`, value: String(buckets[2].count), sub: usd(buckets[2].value) },
    { label: `Rejection rate (${days} days)`, value: decided ? `${Math.round((rejected / decided) * 100)}%` : "—", sub: `${rejected} of ${decided} decided` },
  ];

  return (
    <>
      <h1>Insights</h1>
      <div className="actions" style={{ marginBottom: 12 }}>
        {[30, 90, 365].map((d) => (
          <Link key={d} className={d === days ? "btn" : "btn secondary"} href={`/insights?days=${d}`}>Last {d} days</Link>
        ))}
      </div>
      <div className="row kpis">
        {kpis.map((k) => (
          <div className="card" key={k.label}>
            <div className="muted">{k.label}</div>
            <div className="kpi-value">{k.value}</div>
            <div className="muted">{k.sub}</div>
          </div>
        ))}
      </div>
      <div className="row">
        <div className="card">
          <h2>Open approvals by age</h2>
          <table className="grid">
            <thead><tr><th>Waiting</th><th className="num">POs</th><th className="num">Value</th></tr></thead>
            <tbody>{buckets.map((b) => <tr key={b.label}><td>{b.label}</td><td className="num">{b.count}</td><td className="num">{usd(b.value)}</td></tr>)}</tbody>
          </table>
        </div>
        <div className="card">
          <h2>Approved spend by site ({days} days)</h2>
          <table className="grid">
            <thead><tr><th>Site</th><th className="num">POs</th><th className="num">Direct</th><th className="num">Indirect</th><th className="num">Total</th></tr></thead>
            <tbody>
              {[...bySite.entries()].map(([k, e]) => (
                <tr key={k}><td>{k}</td><td className="num">{e.n}</td><td className="num">{usd(e.direct)}</td><td className="num">{usd(e.indirect)}</td><td className="num">{usd(e.value)}</td></tr>
              ))}
              {!bySite.size && <tr><td colSpan={5} className="muted">No approved POs in this period.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div className="card">
        <h2>Oldest open approvals</h2>
        <table className="grid stack">
          <thead><tr><th>PO</th><th>Site</th><th>Vendor</th><th className="num">Amount</th><th>Waiting on</th><th className="num">Business days</th></tr></thead>
          <tbody>
            {open.slice(0, 15).map((o) => (
              <tr key={o.step.id}>
                <td data-label="PO"><Link href={`/po/${o.p.id}`}>{o.p.poNumber ?? o.p.reqNumber}</Link>{o.step.revision > 0 && ` rev ${o.step.revision}`}</td>
                <td data-label="Site">{o.p.site.code}</td><td data-label="Vendor">{o.p.vendor.name}</td><td className="num" data-label="Amount">{usd(o.total)}</td>
                <td data-label="Waiting on">{ROLE_LABELS[o.step.role]}</td>
                <td className="num" data-label="Business days">{o.waited >= ESCALATE_AFTER_DAYS ? <span className="tag red">{o.waited}</span> : o.waited >= REMIND_AFTER_DAYS ? <span className="tag amber">{o.waited}</span> : o.waited}</td>
              </tr>
            ))}
            {!open.length && <tr><td colSpan={6} className="muted">Nothing is waiting.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h2>Approver response time ({days} days)</h2>
        <p className="muted">From the moment a PO reached the approver to their decision, in elapsed hours or days.</p>
        <table className="grid">
          <thead><tr><th>Approver</th><th>Role</th><th className="num">Decisions</th><th className="num">Average</th><th className="num">Slowest</th><th></th></tr></thead>
          <tbody>
            {approvers.map((a) => (
              <tr key={a.name}><td>{a.name}</td><td>{a.role}</td><td className="num">{a.n}</td><td className="num">{fmtDur(a.avg)}</td><td className="num">{fmtDur(a.max)}</td><td><Bar value={a.avg} max={maxAvg} /></td></tr>
            ))}
            {!approvers.length && <tr><td colSpan={6} className="muted">No decisions in this period.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

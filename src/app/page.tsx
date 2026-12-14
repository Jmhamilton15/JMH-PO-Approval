import Link from "next/link";
import { prisma } from "@/lib/db";
import { dt, STATUS_CLASS, usd } from "@/lib/format";
import { REVIEWER_ROLE } from "@/lib/doa";
import { decisionFor, needsClassificationCheck, roleLabel } from "@/lib/po-service";
import { requireUser } from "@/lib/session";
import Icon from "@/components/Icon";
import { actAction } from "@/app/actions";
import { viewerFor, visibleTo } from "@/lib/access";

type Row = Awaited<ReturnType<typeof loadPos>>[number];

const loadPos = () =>
  prisma.purchaseOrder.findMany({
    orderBy: { submittedAt: "desc" },
    include: { vendor: true, site: true, requester: true, lines: { orderBy: { lineNo: "asc" }, take: 1 }, steps: { orderBy: { seq: "asc" } }, changeOrders: true,
      infoRequests: { where: { answeredAt: null, step: { status: "PENDING" } }, include: { askedBy: true, step: true } } },
  });

/** Short role names so a full approval chain fits on a card. */
const SHORT: Record<string, string> = {
  BUYER: "Buyer", LOCAL_PURCHASING_MGR: "Purch. Mgr", SITE_PURCHASING_MGR: "Purch. Mgr", SITE_CONTROLLER: "Controller", PLANT_GM: "Plant GM",
  REGIONAL_SCM: "Regional SCM", BU_CFO: "BU CFO", BU_PRESIDENT: "BU Pres.", FT_CFO: "FT CFO", FT_PRESIDENT: "FT Pres.", ITT_CFO: "ITT CFO",
  ITT_CEO: "ITT CEO", FT_LEGAL: "FT Legal", BOARD: "Board",
};
const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join("");
const since = (d: Date) => {
  const h = (Date.now() - d.getTime()) / 3_600_000;
  return h < 1 ? "under an hour" : h < 24 ? `${Math.round(h)} hr${Math.round(h) === 1 ? "" : "s"}` : `${Math.round(h / 24)} day${Math.round(h / 24) === 1 ? "" : "s"}`;
};
const greeting = () => {
  const h = Number(new Date().toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone: "America/New_York" }));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};
const statusText = (p: Row) =>
  p.infoRequests.length ? "Needs info" : p.changeOrders.some((c) => c.status === "PENDING") ? "Change pending" : p.status[0] + p.status.slice(1).toLowerCase();

function Chain({ po }: { po: Row }) {
  const cur = po.steps.find((s) => s.status === "PENDING");
  const steps = po.steps.filter((s) => s.revision === (cur?.revision ?? 0) && s.status !== "SKIPPED");
  return (
    <div className="chain" aria-label="Approval chain">
      {steps.map((s) => (
        <div key={s.id} className={`s ${s.status === "APPROVED" || s.status === "REVIEWED" ? "done" : s.status === "PENDING" ? "now" : ""}`}>
          <span className="dot">{(s.status === "APPROVED" || s.status === "REVIEWED") && <Icon name="check" size={12} />}</span>
          {SHORT[s.role] ?? roleLabel(s.role)}
        </div>
      ))}
    </div>
  );
}

function WaitCard({ po }: { po: Row }) {
  const cur = po.steps.find((s) => s.status === "PENDING")!;
  const change = cur.revision > 0 ? po.changeOrders.find((c) => c.revision === cur.revision) : null;
  // Anything that needs a closer look (classification check, split, new vendor, change order) opens the PO instead of one-tap approval.
  const quick = !needsClassificationCheck(po, cur) && !po.splitFlagged && !po.newVendor && !change;
  return (
    <div className="wc">
      <div className="r1">
        <Link className="req" href={`/po/${po.id}`}>{po.poNumber ?? po.reqNumber}{change && ` · change rev ${change.revision}`}</Link>
        <span className={`tag ${po.spendType === "DIRECT" ? "blue" : "gray"}`}>{po.spendType === "DIRECT" ? "Direct" : "Indirect"}</span>
      </div>
      <div>
        <div className="amt">{usd(change ? change.newTotal : po.total)}</div>
        <div className="v">{po.vendor.name}</div>
        <div className="what">{po.lines[0]?.description ?? po.justification}</div>
      </div>
      <div className="tags">
        {po.isIntercompany && <span className="tag blue">Intercompany</span>}
        {po.isLegal && <span className="tag blue">Legal</span>}
        {po.classificationChanged && <span className="tag amber">Reclassified</span>}
        {needsClassificationCheck(po, cur) && <span className="tag amber">Confirm type</span>}
        {po.splitFlagged && <span className="tag red">Possible split</span>}
        {po.newVendor && <span className="tag red">New vendor</span>}
        {po.confidential && <span className="tag conf">Confidential</span>}
      </div>
      <Chain po={po} />
      <div className="acts">
        {quick ? (
          <form>
            <input type="hidden" name="poId" value={po.id} />
            <input type="hidden" name="comment" value="" />
            <button formAction={actAction.bind(null, "APPROVE")}><Icon name="check" size={16} />{cur.role === REVIEWER_ROLE ? "Pass it on" : "Approve"}</button>
          </form>
        ) : (
          <Link className="btn" href={`/po/${po.id}`}>Review and decide</Link>
        )}
        {quick && <Link className="btn secondary" href={`/po/${po.id}`}>Review</Link>}
      </div>
      <div className="foot"><span>From {po.requester.name}</span><span>Waiting {since(po.submittedAt)}</span></div>
    </div>
  );
}

function PoTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <div className="empty"><b>Nothing here yet</b>Requisitions you raise or can see will show up here.</div>;
  return (
    <table className="grid stack">
      <thead>
        <tr><th>Requisition</th><th>Vendor</th><th>Site</th><th>Type</th><th>Requester</th><th>Status</th><th>Waiting on</th><th className="num">Total</th></tr>
      </thead>
      <tbody>
        {rows.map((p) => {
          const cur = p.steps.find((s) => s.status === "PENDING");
          const st = statusText(p);
          return (
            <tr key={p.id}>
              <td data-label="Requisition">
                <Link href={`/po/${p.id}`}>{p.reqNumber}</Link>{p.confidential && <> <span className="tag conf" title="Confidential">Conf.</span></>}
                {p.poNumber && <div className="muted" style={{ fontSize: 12 }}>{p.poNumber}</div>}
              </td>
              <td data-label="Vendor">{p.vendor.name}</td>
              <td data-label="Site">{p.site.code}</td>
              <td data-label="Type"><span className={`tag ${p.spendType === "DIRECT" ? "blue" : "gray"}`}>{p.spendType === "DIRECT" ? "Direct" : "Indirect"}</span></td>
              <td data-label="Requester"><span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}><span className="avatar" style={{ width: 26, height: 26, fontSize: 10 }}>{initials(p.requester.name)}</span>{p.requester.name}</span></td>
              <td data-label="Status">
                <span className={st === "Change pending" ? "tag blue" : st === "Needs info" ? "tag amber" : STATUS_CLASS[p.status]}>{st}</span>
                {p.splitFlagged && <> <span className="tag red">Split?</span></>}
                {p.newVendor && <> <span className="tag red">New vendor</span></>}
              </td>
              <td data-label="Waiting on">{p.infoRequests.length ? `${p.requester.name} (question)` : cur ? roleLabel(cur.role) : <span className="muted">{dt(p.closedAt)}</span>}</td>
              <td className="num" data-label="Total"><b>{usd(p.total)}</b></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const TABS = [["all", "All"], ["mine", "Mine"], ["pending", "Pending"], ["approved", "Approved"]] as const;

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab = "all" } = await searchParams;
  const me = await requireUser();
  const all = visibleTo(await viewerFor(me), await loadPos());
  const waiting: Row[] = [];
  for (const p of all.filter((p) => p.steps.some((s) => s.status === "PENDING"))) {
    const { decision } = await decisionFor(me.id, p.id);
    if (decision.ok) waiting.push(p);
  }
  const pending = all.filter((p) => p.status === "PENDING");
  const askMe = all.filter((p) => p.infoRequests.some((q) => {
    const co = q.step.revision ? p.changeOrders.find((c) => c.revision === q.step.revision) : null;
    return (co ? co.requesterId : p.requesterId) === me.id;
  }));
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const approved = all.filter((p) => p.status === "APPROVED");
  const approvedThisMonth = approved.filter((p) => p.closedAt && p.closedAt >= monthStart);
  const cycle = approved.filter((p) => p.closedAt).map((p) => (p.closedAt!.getTime() - p.submittedAt.getTime()) / 86_400_000);
  const avgDays = cycle.length ? cycle.reduce((a, b) => a + b, 0) / cycle.length : 0;
  const lists: Record<string, Row[]> = {
    all, mine: all.filter((p) => p.requesterId === me.id), pending, approved,
  };
  const rows = lists[tab] ?? all;
  const first = me.name.split(" ")[0];

  return (
    <>
      <div className="hello">
        <div>
          <h1>{greeting()}, {first}</h1>
          <p className="lede">
            {askMe.length ? `${askMe.length === 1 ? "An approver has a question" : `Approvers have ${askMe.length} questions`} for you. ` : ""}{waiting.length === 0 ? "Nothing is waiting on your signature." : waiting.length === 1 ? "One requisition is waiting on your signature." : `${waiting.length} requisitions are waiting on your signature.`}
          </p>
        </div>
        <Link className="btn" href="/po/new"><Icon name="plus" size={16} />New requisition</Link>
      </div>

      <div className="kpis4">
        <div className="kpi"><div className="ico blue"><Icon name="inbox" size={20} /></div><b>{waiting.length}</b><span>Waiting on you</span></div>
        <div className="kpi"><div className="ico slate"><Icon name="dollar" size={20} /></div><b>{usd(pending.reduce((s, p) => s + Number(p.total), 0)).replace(/\.\d\d$/, "")}</b><span>Pending value</span>{pending.length > 0 && <em>{pending.length} open</em>}</div>
        <div className="kpi"><div className="ico green"><Icon name="check" size={20} /></div><b>{approvedThisMonth.length}</b><span>Approved this month</span></div>
        <div className="kpi"><div className="ico amber"><Icon name="clock" size={20} /></div><b>{!cycle.length ? "—" : avgDays >= 1 ? `${avgDays.toFixed(1)} days` : `${Math.max(1, Math.round(avgDays * 24))} hr${Math.round(avgDays * 24) > 1 ? "s" : ""}`}</b><span>Average approval time</span></div>
      </div>

      {askMe.length > 0 && (
        <>
          <div className="sechead"><h2>Questions for you</h2><span className="muted">Approval is paused until you answer</span></div>
          <div className="wcards">
            {askMe.map((p) => {
              const q = p.infoRequests[0];
              return (
                <div className="wc askcard" key={p.id}>
                  <div className="r1"><Link className="req" href={`/po/${p.id}`}>{p.poNumber ?? p.reqNumber}</Link><span className="tag amber">Needs your answer</span></div>
                  <div><div className="v">{p.vendor.name} · {usd(p.total)}</div><div className="what">{q.askedBy.name} asked {since(q.askedAt)} ago:</div></div>
                  <blockquote style={{ margin: 0 }}>{q.question}</blockquote>
                  <div className="acts"><Link className="btn" href={`/po/${p.id}`}>Answer</Link></div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <div className="sechead" id="waiting"><h2>Waiting on your approval</h2>{waiting.length > 0 && <span className="muted">{waiting.length} to review</span>}</div>
      {waiting.length ? (
        <div className="wcards">{waiting.map((p) => <WaitCard key={p.id} po={p} />)}</div>
      ) : (
        <div className="card empty" style={{ marginBottom: 32 }}><b>You&apos;re all caught up</b>Use the role switcher to see another approver&apos;s queue.</div>
      )}

      <div className="sechead"><h2>Requisitions</h2><a href="/export"><Icon name="download" size={14} /> Approved POs (CSV)</a></div>
      <div className="card">
        <div className="tabs">
          {TABS.map(([k, label]) => (
            <Link key={k} href={k === "all" ? "/" : `/?tab=${k}`} className={tab === k ? "on" : ""}>{label}<span className="n">{lists[k].length}</span></Link>
          ))}
        </div>
        <PoTable rows={rows} />
      </div>
    </>
  );
}

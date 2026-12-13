import Link from "next/link";
import { prisma } from "@/lib/db";
import { dt } from "@/lib/format";
import { ESCALATE_AFTER_DAYS, REMIND_AFTER_DAYS } from "@/lib/notify";
import { requireUser } from "@/lib/session";
import { retryEmailsAction, runRemindersAction } from "@/app/actions";

export default async function Outbox({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; mine?: string }> }) {
  const { ok, error, mine } = await searchParams;
  const me = await requireUser();
  const isAdmin = me.roles.some((r) => r.role === "DOA_ADMIN");
  // Emails describe POs, so only DOA Administrators see everyone's; others see their own.
  const onlyMine = !!mine || !isAdmin;
  const rows = await prisma.notification.findMany({ where: onlyMine ? { toUserId: me.id } : {}, orderBy: { createdAt: "desc" }, take: 200 });
  const configured = !!process.env.RESEND_API_KEY;
  const redirectTo = process.env.EMAIL_REDIRECT_TO;
  return (
    <>
      {ok && <div className="ok">{ok}</div>}
      {error && <div className="error">{error}</div>}
      <h1>Email outbox</h1>
      <div className="note">
        {configured ? (
          <>Emails are sent through Resend{redirectTo ? <> and, for the demo, all go to <strong>{redirectTo}</strong> marked with who they were for</> : null}.</>
        ) : (
          <>No email service is set up, so emails are only recorded here. Add RESEND_API_KEY in Render to send them.</>
        )}{" "}
        Approvers are emailed when a PO reaches them, reminded daily from {REMIND_AFTER_DAYS} business days, and the next approver and Site
        Controller are told after {ESCALATE_AFTER_DAYS} business days.
      </div>
      <div className="actions" style={{ marginBottom: 12 }}>
        {isAdmin ? <Link className="btn secondary" href={mine ? "/outbox" : "/outbox?mine=1"}>{mine ? "Show all" : "Show only mine"}</Link> : <span className="muted">Showing emails sent to you.</span>}
        {isAdmin && (
          <>
            <form action={runRemindersAction}><button className="secondary">Run reminders now</button></form>
            <form action={retryEmailsAction}><button className="secondary">Retry failed</button></form>
          </>
        )}
      </div>
      <div className="card">
        <table className="grid">
          <thead><tr><th>When</th><th>To</th><th>Type</th><th>Subject</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((n) => (
              <tr key={n.id}>
                <td>{dt(n.createdAt)}</td>
                <td>{n.toName}<div className="muted">{n.toEmail}</div></td>
                <td>{n.kind.replace(/_/g, " ").toLowerCase()}</td>
                <td>
                  <details><summary>{n.subject}</summary><pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{n.body}</pre></details>
                  {n.poId && <Link href={`/po/${n.poId}`}>Open PO</Link>}
                </td>
                <td>{n.sentAt ? <span className="tag green">Sent</span> : n.error ? <><span className="tag red" title={n.error}>Failed</span><div className="muted" style={{ fontSize: 12, marginTop: 4, wordBreak: "break-word" }}>{n.error}</div></> : <span className="tag gray">{configured ? "Queued" : "Not sent"}</span>}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5} className="muted">No emails yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

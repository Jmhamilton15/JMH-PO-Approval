import { prisma } from "@/lib/db";
import { dt } from "@/lib/format";
import { REPORTS } from "@/lib/reports";
import { requireUser } from "@/lib/session";
import { attestAccessReviewAction } from "@/app/actions";

export default async function Reports({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const me = await requireUser();
  const isAdmin = me.roles.some((r) => r.role === "DOA_ADMIN");
  const reviews = await prisma.accessReview.findMany({ orderBy: { completedAt: "desc" }, take: 12 });
  const now = new Date();
  const quarter = `${now.getFullYear()} Q${Math.floor(now.getMonth() / 3) + 1}`;
  return (
    <>
      {ok && <div className="ok">{ok}</div>}
      {error && <div className="error">{error}</div>}
      <h1>Audit reports</h1>
      <div className="note">Each report downloads as a CSV that opens in Excel. Leave the dates blank for everything.</div>
      <div className="card">
        <table className="grid">
          <thead><tr><th>Report</th><th>What it shows</th><th>Download</th></tr></thead>
          <tbody>
            {Object.entries(REPORTS).map(([key, r]) => (
              <tr key={key}>
                <td><strong>{r.title}</strong></td>
                <td>{r.about}</td>
                <td style={{ minWidth: 330 }}>
                  <form action={`/reports/${key}`} method="get" className="actions" style={{ alignItems: "center" }}>
                    {r.dated && (
                      <>
                        <input type="date" name="from" aria-label="From" style={{ width: 130 }} />
                        <input type="date" name="to" aria-label="To" style={{ width: 130 }} />
                      </>
                    )}
                    <button className="secondary">CSV</button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h2>Quarterly access review</h2>
        <p className="muted">
          Download the user access list, check that every role is still needed, request any removals on People &amp; roles,
          then record the review here. The sign-off saves a snapshot of everyone&apos;s roles at that moment.
        </p>
        {isAdmin ? (
          <form action={attestAccessReviewAction}>
            <div className="row">
              <label>Period<input name="period" defaultValue={quarter} required /></label>
              <label>Result and follow-ups<input name="note" placeholder="e.g. All roles confirmed; removal of X requested" required /></label>
            </div>
            <button>Record access review as complete</button>
          </form>
        ) : (
          <p className="muted">A DOA Administrator records the review.</p>
        )}
        <table className="grid" style={{ marginTop: 12 }}>
          <thead><tr><th>Period</th><th>Reviewed by</th><th>When</th><th>Result</th><th className="num">Role holders</th></tr></thead>
          <tbody>
            {reviews.map((r) => (
              <tr key={r.id}><td>{r.period}</td><td>{r.reviewer}</td><td>{dt(r.completedAt)}</td><td>{r.note}</td><td className="num">{(r.snapshot as unknown[]).length}</td></tr>
            ))}
            {!reviews.length && <tr><td colSpan={5} className="muted">No reviews recorded yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

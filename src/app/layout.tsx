import "./globals.css";
import Link from "next/link";
import { prisma } from "@/lib/db";
import { roleLabel } from "@/lib/po-service";
import { currentUser } from "@/lib/session";
import { switchUser } from "./actions";

export const metadata = { title: "PO Approval (prototype)" };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [me, users] = await Promise.all([
    currentUser(),
    prisma.user.findMany({ orderBy: { name: "asc" }, include: { roles: { include: { site: true } } } }),
  ]);
  return (
    <html lang="en">
      <body>
        <header className="top">
          <span className="brand">PO Approval</span>
          <nav>
            <Link href="/">Dashboard</Link>
            <Link href="/po/new">New requisition</Link>
            <Link href="/insights">Insights</Link>
            <Link href="/delegations">Delegations</Link>
            <Link href="/people">People &amp; roles</Link>
            <Link href="/sites">Sites</Link>
            <Link href="/doa">DOA matrix</Link>
            <Link href="/audit">Audit trail</Link>
            <Link href="/reports">Reports</Link>
            <Link href="/outbox">Outbox</Link>
          </nav>
          <form action={switchUser} className="switcher">
            <span>Acting as</span>
            <select name="uid" defaultValue={me?.id}>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.roles.length ? u.roles.map((r) => roleLabel(r.role) + (r.site ? ` ${r.site.code}` : "")).join(", ") : "requester"})
                </option>
              ))}
            </select>
            <button type="submit" className="secondary">Switch</button>
          </form>
        </header>
        <div className="demo-banner">
          Prototype with fictional people and sample data. The role switcher stands in for company sign-in (SSO).
        </div>
        <main>{children}</main>
      </body>
    </html>
  );
}

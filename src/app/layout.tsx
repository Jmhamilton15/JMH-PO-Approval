import "./globals.css";
import { prisma } from "@/lib/db";
import { roleLabel } from "@/lib/po-service";
import { currentUser } from "@/lib/session";
import { SideNav, TabBar } from "@/components/Nav";
import { switchUser } from "./actions";

export const metadata = { title: "PO Approval · Goulds Pumps (prototype)" };
export const viewport = { width: "device-width", initialScale: 1, themeColor: "#407CCA" };
export const dynamic = "force-dynamic";

const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [me, users] = await Promise.all([
    currentUser(),
    prisma.user.findMany({ orderBy: { name: "asc" }, include: { roles: { include: { site: true } } } }),
  ]);
  const switcher = (
    <form action={switchUser} className="switcher">
      <label>
        <span>Acting as (demo sign-in)</span>
        <select name="uid" defaultValue={me?.id}>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} ({u.roles.length ? u.roles.map((r) => roleLabel(r.role) + (r.site ? ` ${r.site.code}` : r.bu ? ` ${r.bu}` : "")).join(", ") : "requester"})
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="secondary">Switch</button>
    </form>
  );
  return (
    <html lang="en">
      <body>
        <div className="shell">
          <aside className="side noprint">
            <img className="logo" src="/logo_color.png" alt="Goulds Pumps, an ITT company" />
            <div className="appname">Purchase approvals</div>
            <SideNav />
            <div className="me">
              {me && (
                <div className="who">
                  <span className="avatar">{initials(me.name)}</span>
                  <div><b>{me.name}</b><small>{me.title}</small></div>
                </div>
              )}
              {switcher}
            </div>
          </aside>
          <div className="page">
            <header className="mtop noprint">
              <img src="/logo_color.png" alt="Goulds Pumps" />
              <details className="acct">
                <summary className="avatar" title="Switch demo user">{me ? initials(me.name) : "?"}</summary>
                <div className="acctpanel">
                  {me && <div className="who"><b>{me.name}</b><small>{me.title}</small></div>}
                  {switcher}
                </div>
              </details>
            </header>
            <div className="demo-banner noprint"><span className="long">Prototype with fictional people and sample data. The role switcher stands in for company sign-in (SSO).</span><span className="short">Prototype · fictional people and sample data. Tap your initials to switch user.</span></div>
            <main>{children}</main>
          </div>
        </div>
        <TabBar />
      </body>
    </html>
  );
}

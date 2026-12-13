"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import Icon from "./Icon";

export const NAV: { href: string; label: string; icon: string; group: "work" | "controls" }[] = [
  { href: "/", label: "Dashboard", icon: "home", group: "work" },
  { href: "/po/new", label: "New requisition", icon: "plus", group: "work" },
  { href: "/insights", label: "Insights", icon: "chart", group: "work" },
  { href: "/delegations", label: "Delegations", icon: "swap", group: "controls" },
  { href: "/people", label: "People & roles", icon: "users", group: "controls" },
  { href: "/sites", label: "Sites", icon: "site", group: "controls" },
  { href: "/doa", label: "DOA matrix", icon: "shield", group: "controls" },
  { href: "/audit", label: "Audit trail", icon: "history", group: "controls" },
  { href: "/reports", label: "Reports", icon: "file", group: "controls" },
  { href: "/outbox", label: "Outbox", icon: "mail", group: "controls" },
];

const isOn = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(href + "/"));

/** Sidebar links, grouped, with the current page highlighted. */
export function SideNav() {
  const path = usePathname();
  return (
    <nav className="sidenav">
      {(["work", "controls"] as const).map((g) => (
        <div key={g}>
          <div className="navsec">{g === "work" ? "Workspace" : "Controls"}</div>
          {NAV.filter((n) => n.group === g).map((n) => (
            <Link key={n.href} href={n.href} className={isOn(path, n.href) && !(n.href === "/" && path !== "/") ? "on" : ""}>
              <Icon name={n.icon} />{n.label}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}

/** Phone tab bar: the three most used pages, a big + for a new requisition, and a sheet with everything else. */
export function TabBar() {
  const path = usePathname();
  const moreOn = NAV.some((n) => n.group === "controls" && isOn(path, n.href));
  return (
    <nav className="tabbar noprint">
      <Link href="/" className={path === "/" ? "on" : ""}><Icon name="home" size={22} />Home</Link>
      <Link href="/#waiting"><Icon name="inbox" size={22} />Approvals</Link>
      <Link href="/po/new" className="fab" aria-label="New requisition"><Icon name="plus" size={24} /></Link>
      <Link href="/insights" className={isOn(path, "/insights") ? "on" : ""}><Icon name="chart" size={22} />Insights</Link>
      <details key={path} className={`more ${moreOn ? "on" : ""}`}>
        <summary><Icon name="menu" size={22} />More</summary>
        <div className="sheet">
          {NAV.filter((n) => n.group === "controls").map((n) => (
            <Link key={n.href} href={n.href} className={isOn(path, n.href) ? "on" : ""}><Icon name={n.icon} />{n.label}</Link>
          ))}
        </div>
      </details>
    </nav>
  );
}

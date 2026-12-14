import { describe, expect, it } from "vitest";
import { businessDaysBetween } from "./business-days";
import { detectSplit } from "./split";
import { isPureReduction, sameLines } from "./change";
import { attachmentProblems } from "./attachments";
import { roleChangeProblems, siteProblems } from "./admin-service";
import { computeRoute, DoaConfig, FT_DOA_V5, validateConfig } from "./doa";
import { canAct, reviewersLeft } from "./sod";

const config: DoaConfig = {
  ...FT_DOA_V5,
  sites: {
    ALL: { optionalRoles: ["LOCAL_PURCHASING_MGR", "SITE_PURCHASING_MGR", "REGIONAL_SCM"], limitOverrides: {} },
    NONE: { optionalRoles: [], limitOverrides: {} },
    STRICT: { optionalRoles: ["SITE_PURCHASING_MGR"], limitOverrides: { INDIRECT: { SITE_CONTROLLER: 5_000 } } },
  },
};

const roles = (amount: number, spendType: "DIRECT" | "INDIRECT", extra: Partial<Parameters<typeof computeRoute>[1]> = {}) =>
  computeRoute(config, { amount, spendType, siteCode: "ALL", isIntercompany: false, isLegal: false, ...extra }).map((s) => s.role);

describe("direct material", () => {
  it("matches the DOA's own $2M example", () => {
    expect(roles(2_000_000, "DIRECT")).toEqual([
      "BUYER", "LOCAL_PURCHASING_MGR", "SITE_CONTROLLER", "PLANT_GM", "REGIONAL_SCM",
      "BU_CFO", "BU_PRESIDENT", "FT_CFO", "FT_PRESIDENT",
    ]);
  });
  it("buyer alone up to $50k", () => {
    expect(roles(50_000, "DIRECT")).toEqual(["BUYER"]);
    expect(roles(50_000.01, "DIRECT")).toEqual(["BUYER", "LOCAL_PURCHASING_MGR"]);
  });
  it("shared limits: controller and GM both approve", () => {
    expect(roles(200_000, "DIRECT", { siteCode: "NONE" })).toEqual(["BUYER", "SITE_CONTROLLER", "PLANT_GM"]);
  });
  it("over $10M adds the Board", () => {
    const r = roles(12_000_000, "DIRECT");
    expect(r.at(-1)).toBe("BOARD");
    expect(r).toContain("ITT_CEO");
  });
  it("intercompany stops at the Plant GM", () => {
    expect(roles(3_000_000, "DIRECT", { isIntercompany: true, siteCode: "NONE" })).toEqual(["BUYER", "SITE_CONTROLLER", "PLANT_GM"]);
    expect(roles(30_000, "DIRECT", { isIntercompany: true })).toEqual(["BUYER"]);
  });
});

describe("indirect", () => {
  it("$6,007.44 MRO order goes to the site controller", () => {
    expect(roles(6_007.44, "INDIRECT")).toEqual(["SITE_PURCHASING_MGR", "SITE_CONTROLLER"]);
  });
  it("$300k needs FT President", () => {
    expect(roles(300_000, "INDIRECT", { siteCode: "NONE" })).toEqual([
      "SITE_CONTROLLER", "PLANT_GM", "BU_CFO", "BU_PRESIDENT", "FT_CFO", "FT_PRESIDENT",
    ]);
  });
  it("legal spend adds FT Legal", () => {
    expect(roles(1_000, "INDIRECT", { isLegal: true })).toEqual(["SITE_PURCHASING_MGR", "FT_LEGAL"]);
  });
  it("stricter local limit pushes a $6k order to the GM", () => {
    expect(roles(6_000, "INDIRECT", { siteCode: "STRICT" })).toEqual(["SITE_PURCHASING_MGR", "SITE_CONTROLLER", "PLANT_GM"]);
  });
});

describe("config validation", () => {
  it("rejects a local limit looser than FT's", () => {
    const bad = { ...config, sites: { X: { optionalRoles: [], limitOverrides: { INDIRECT: { SITE_CONTROLLER: 50_000 } } } } };
    expect(validateConfig(bad).length).toBe(1);
    expect(validateConfig(config)).toEqual([]);
  });
});

describe("segregation of duties", () => {
  const assignments = [
    { userId: "ctrl", role: "SITE_CONTROLLER", siteId: "s1" },
    { userId: "cfo", role: "BU_CFO", siteId: null, bu: "Industrial Process" },
  ];
  const step = { role: "SITE_CONTROLLER", status: "PENDING", siteId: "s1", siteBu: "Industrial Process", requesterId: "req", priorSignerIds: [] as string[] };
  const today = new Date("2026-12-13T12:00:00Z");
  const del = { delegatorId: "ctrl", delegateId: "deputy", startsOn: new Date("2026-12-10"), endsOn: new Date("2026-12-20"), revokedAt: null };

  it("role holder can approve", () => expect(canAct("ctrl", step, assignments, [], today)).toEqual({ ok: true, onBehalfOfId: null }));
  it("requester cannot approve own PO", () =>
    expect(canAct("ctrl", { ...step, requesterId: "ctrl" }, assignments, [], today).ok).toBe(false));
  it("one person cannot sign two levels", () =>
    expect(canAct("ctrl", { ...step, priorSignerIds: ["ctrl"] }, assignments, [], today).ok).toBe(false));
  it("wrong site is refused", () => expect(canAct("ctrl", { ...step, siteId: "s2" }, assignments, [], today).ok).toBe(false));
  it("delegate acts on behalf within dates", () =>
    expect(canAct("deputy", step, assignments, [del], today)).toEqual({ ok: true, onBehalfOfId: "ctrl" }));
  it("expired or revoked delegation is refused", () => {
    expect(canAct("deputy", step, assignments, [del], new Date("2026-12-21T12:00:00Z")).ok).toBe(false);
    expect(canAct("deputy", step, assignments, [{ ...del, revokedAt: new Date() }], today).ok).toBe(false);
  });
  it("delegate who raised the PO cannot approve it", () =>
    expect(canAct("deputy", { ...step, requesterId: "deputy" }, assignments, [del], today).ok).toBe(false));
  it("BU officer approves only in their own BU", () => {
    const cfoStep = { ...step, role: "BU_CFO" };
    expect(canAct("cfo", cfoStep, assignments, [], today).ok).toBe(true);
    expect(canAct("cfo", { ...cfoStep, siteId: "s9", siteBu: "Industrial Process" }, assignments, [], today).ok).toBe(true);
    expect(canAct("cfo", { ...cfoStep, siteBu: "Other BU" }, assignments, [], today).ok).toBe(false);
  });
  it("a delegate of a BU officer is limited to that BU too", () => {
    const d = { ...del, delegatorId: "cfo" };
    expect(canAct("deputy", { ...step, role: "BU_CFO", siteBu: "Other BU" }, assignments, [d], today).ok).toBe(false);
  });
});

describe("site setup rules", () => {
  const site = { code: "4200", name: "New Plant", bu: "Industrial Process", address: "", isNew: true };
  it("valid new site", () => expect(siteProblems(site, ["3100"])).toEqual([]));
  it("code must be new and well formed", () => {
    expect(siteProblems({ ...site, code: "3100" }, ["3100"]).length).toBe(1);
    expect(siteProblems({ ...site, code: "a b" }, []).length).toBe(1);
  });
  it("name and BU are required", () => expect(siteProblems({ ...site, name: " ", bu: "" }, []).length).toBe(2));
  it("an edit must name an existing site", () => expect(siteProblems({ ...site, isNew: false }, ["3100"]).length).toBe(1));
});

describe("role change rules", () => {
  const base = { action: "GRANT", role: "PLANT_GM", siteId: "s1", subjectId: "u2", actorId: "admin", alreadyHeld: false };
  it("valid grant", () => expect(roleChangeProblems(base)).toEqual([]));
  it("cannot change own access", () => expect(roleChangeProblems({ ...base, subjectId: "admin" }).length).toBe(1));
  it("site role needs a site", () => expect(roleChangeProblems({ ...base, siteId: null }).length).toBe(1));
  it("global role takes no site", () => expect(roleChangeProblems({ ...base, role: "FT_CFO" }).length).toBe(1));
  it("BU role needs a BU and no site", () => {
    expect(roleChangeProblems({ ...base, role: "BU_CFO", siteId: null }).length).toBe(1);
    expect(roleChangeProblems({ ...base, role: "BU_CFO", siteId: null, bu: "Industrial Process" })).toEqual([]);
    expect(roleChangeProblems({ ...base, role: "FT_CFO", siteId: null, bu: "Industrial Process" }).length).toBe(1);
  });
  it("no duplicate grant or missing revoke", () => {
    expect(roleChangeProblems({ ...base, alreadyHeld: true }).length).toBe(1);
    expect(roleChangeProblems({ ...base, action: "REVOKE" }).length).toBe(1);
  });
});

describe("attachment rules", () => {
  const f = (name: string, size = 100) => ({ name, type: "", bytes: Buffer.alloc(size) });
  it("accepts a PDF quote", () => expect(attachmentProblems([f("quote.pdf")])).toEqual([]));
  it("refuses HTML, SVG and executables", () => expect(attachmentProblems([f("a.html"), f("b.svg"), f("c.exe")]).length).toBe(3));
  it("refuses files over 10 MB and empty files", () => {
    expect(attachmentProblems([f("big.pdf", 10 * 1024 * 1024 + 1)]).length).toBe(1);
    expect(attachmentProblems([f("empty.pdf", 0)]).length).toBe(1);
  });
  it("limits files per upload", () => expect(attachmentProblems([1, 2, 3, 4, 5, 6].map((i) => f(`${i}.pdf`))).length).toBe(1));
});

describe("change order rules", () => {
  const oil = { qty: 2, uom: "DR", partNo: "99448902", description: "Mobil DTE 10", unitPrice: 3003.72 };
  const kit = { qty: 1, uom: "KIT", partNo: "K1", description: "Kit", unitPrice: 500 };
  it("lower quantity is a pure reduction", () => expect(isPureReduction([oil, kit], [{ ...oil, qty: 1 }, kit])).toBe(true));
  it("removing a line is a pure reduction", () => expect(isPureReduction([oil, kit], [oil])).toBe(true));
  it("price change is not", () => expect(isPureReduction([oil], [{ ...oil, qty: 1, unitPrice: 4000 }])).toBe(false));
  it("swapping an item is not, even if cheaper", () => expect(isPureReduction([oil], [{ ...kit }])).toBe(false));
  it("increase is not", () => expect(isPureReduction([oil], [{ ...oil, qty: 3 }])).toBe(false));
  it("detects no change", () => expect(sameLines([oil, kit], [kit, oil])).toBe(true));
});

describe("split purchase detection", () => {
  const input = { spendType: "INDIRECT" as const, amount: 9_000, siteCode: "NONE", isIntercompany: false, isLegal: false };
  it("flags two POs that together exceed the controller limit", () => {
    const r = detectSplit(config, input, [{ reqNumber: "A", total: 9_000 }]);
    expect(r?.combinedAmount).toBe(18_000);
    expect(r?.aloneFinalRole).toBe("SITE_CONTROLLER");
    expect(r?.combinedFinalRole).toBe("PLANT_GM");
  });
  it("ignores small repeat buys that stay in the same band", () =>
    expect(detectSplit(config, { ...input, amount: 3_000 }, [{ reqNumber: "A", total: 2_000 }])).toBeNull());
  it("no others, no flag", () => expect(detectSplit(config, input, [])).toBeNull());
});

describe("business days", () => {
  it("skips weekends", () => {
    // Friday 2026-12-11 12:00 to Tuesday 2026-12-15 13:00 = Mon + Tue
    expect(businessDaysBetween(new Date("2026-12-11T12:00:00Z"), new Date("2026-12-15T13:00:00Z"))).toBe(2);
  });
  it("less than a day is zero", () => expect(businessDaysBetween(new Date("2026-12-14T09:00:00Z"), new Date("2026-12-14T17:00:00Z"))).toBe(0));
});

describe("extra site reviewer", () => {
  const cfg: DoaConfig = {
    ...FT_DOA_V5,
    sites: { SF: { optionalRoles: ["LOCAL_PURCHASING_MGR", "SITE_PURCHASING_MGR"], limitOverrides: {}, reviewAbove: 2_000 } },
  };
  const r = (amount: number, spendType: "DIRECT" | "INDIRECT", extra: Partial<Parameters<typeof computeRoute>[1]> = {}) =>
    computeRoute(cfg, { amount, spendType, siteCode: "SF", isIntercompany: false, isLegal: false, ...extra }).map((s) => s.role);

  it("skips POs at or below the amount", () => {
    expect(r(2_000, "INDIRECT")).toEqual(["SITE_PURCHASING_MGR"]);
  });
  it("goes just before the final approver when the route stays at the site", () => {
    expect(r(8_000, "INDIRECT")).toEqual(["SITE_PURCHASING_MGR", "SITE_REVIEWER", "SITE_CONTROLLER"]);
    expect(r(60_000, "DIRECT")).toEqual(["BUYER", "SITE_REVIEWER", "LOCAL_PURCHASING_MGR"]);
  });
  it("goes after the site approvers and before BU or HQ", () => {
    expect(r(30_000, "INDIRECT")).toEqual(["SITE_PURCHASING_MGR", "SITE_CONTROLLER", "PLANT_GM", "SITE_REVIEWER", "BU_CFO"]);
    expect(r(300_000, "INDIRECT", { isLegal: true })).toEqual([
      "SITE_PURCHASING_MGR", "SITE_CONTROLLER", "PLANT_GM", "SITE_REVIEWER", "BU_CFO", "BU_PRESIDENT", "FT_CFO", "FT_PRESIDENT", "FT_LEGAL",
    ]);
  });
  it("stays before the Plant GM on intercompany POs", () => {
    expect(r(3_000_000, "DIRECT", { isIntercompany: true }).slice(-2)).toEqual(["SITE_REVIEWER", "PLANT_GM"]);
  });
  it("does not count as a split purchase", () => {
    expect(detectSplit(cfg, { amount: 1_500, spendType: "INDIRECT", siteCode: "SF", isIntercompany: false, isLegal: false }, [{ reqNumber: "R1", total: 1_000 }]))
      .not.toBeNull(); // 2,500 crosses the $2,000 purchasing manager limit, which is a real split
    expect(detectSplit(cfg, { amount: 3_000, spendType: "INDIRECT", siteCode: "SF", isIntercompany: false, isLegal: false }, [{ reqNumber: "R1", total: 1_000 }]))
      .toBeNull();
  });
  it("rejects a negative amount", () => {
    expect(validateConfig({ ...cfg, sites: { SF: { ...cfg.sites.SF, reviewAbove: -1 } } })).toContain("Site SF: the extra review amount must be zero or more");
  });
});

describe("reviewersLeft", () => {
  const a = [
    { userId: "gm", role: "PLANT_GM", siteId: "s1" },
    { userId: "ops", role: "SITE_MEMBER", siteId: "s1" },
  ];
  it("drops reviewers who approve elsewhere on the route, signed already, or raised the PO", () => {
    expect(reviewersLeft(["gm", "ops"], a, ["SITE_CONTROLLER", "PLANT_GM"], "s1", "IP", [])).toEqual(["ops"]);
    expect(reviewersLeft(["gm"], a, ["SITE_CONTROLLER", "PLANT_GM"], "s1", "IP", [])).toEqual([]);
    expect(reviewersLeft(["gm"], a, ["BU_CFO"], "s1", "IP", [])).toEqual(["gm"]);
    expect(reviewersLeft(["gm"], a, ["BU_CFO"], "s1", "IP", ["gm"])).toEqual([]);
  });
});

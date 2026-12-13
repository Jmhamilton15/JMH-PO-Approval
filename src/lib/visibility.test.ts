import { describe, expect, it } from "vitest";
import { canView, type Viewer, type VisiblePo } from "./visibility";

const SF = "site-sf", S2 = "site-2", IP = "Industrial Process";
const v = (id: string, roles: [string, string | null, string?][], delegations: Viewer["delegations"] = []): Viewer => ({
  id, roles: roles.map(([role, siteId, bu]) => ({ userId: id, role, siteId, bu: bu ?? null })), delegations,
});
const po = (o: Partial<VisiblePo> = {}): VisiblePo => ({
  siteId: SF, siteBu: IP, requesterId: "req", confidential: false,
  steps: [
    { role: "SITE_PURCHASING_MGR", status: "APPROVED", actedById: "chris" },
    { role: "SITE_CONTROLLER", status: "PENDING", actedById: null },
    { role: "FT_LEGAL", status: "WAITING", actedById: null },
  ],
  ...o,
});
const today = new Date("2026-12-13T12:00:00Z");

describe("PO visibility", () => {
  it("site staff see their own site's POs but not another site's", () => {
    const member = v("pat", [["SITE_MEMBER", SF]]);
    expect(canView(member, po(), today)).toBe(true);
    expect(canView(member, po({ siteId: S2 }), today)).toBe(false);
  });

  it("a person with no role sees only their own POs", () => {
    expect(canView(v("req", []), po(), today)).toBe(true);
    expect(canView(v("x", []), po(), today)).toBe(false);
  });

  it("BU roles see their BU only; company-wide roles see every site", () => {
    expect(canView(v("cfo", [["BU_CFO", null, IP]]), po(), today)).toBe(true);
    expect(canView(v("cfo", [["BU_CFO", null, "Other BU"]]), po(), today)).toBe(false);
    expect(canView(v("ft", [["FT_CFO", null]]), po({ siteId: S2 }), today)).toBe(true);
  });

  it("confidential POs hide from site staff not on the approval chain", () => {
    const c = po({ confidential: true });
    expect(canView(v("pat", [["SITE_MEMBER", SF]]), c, today)).toBe(false);
    expect(canView(v("dana", [["BUYER", SF]]), c, today)).toBe(false);
    expect(canView(v("ftcfo", [["FT_CFO", null]]), c, today)).toBe(false);
  });

  it("confidential POs stay visible to requester, chain, signers, admins and change requesters", () => {
    const c = po({ confidential: true, involvedIds: ["changer"] });
    expect(canView(v("req", []), c, today)).toBe(true);
    expect(canView(v("jordan", [["SITE_CONTROLLER", SF]]), c, today)).toBe(true);
    expect(canView(v("other-ctrl", [["SITE_CONTROLLER", S2]]), c, today)).toBe(false);
    expect(canView(v("legal", [["FT_LEGAL", null]]), c, today)).toBe(true);
    expect(canView(v("chris", []), c, today)).toBe(true);
    expect(canView(v("admin", [["DOA_ADMIN", null]]), c, today)).toBe(true);
    expect(canView(v("changer", []), c, today)).toBe(true);
  });

  it("skipped steps don't grant access to a confidential PO", () => {
    const c = po({ confidential: true, steps: [{ role: "PLANT_GM", status: "SKIPPED", actedById: null }] });
    expect(canView(v("gm", [["PLANT_GM", SF]]), c, today)).toBe(false);
  });

  it("an active delegate sees what the delegator sees, but not admin rights", () => {
    const del = (startsOn: string, endsOn: string, revokedAt: Date | null = null, role = "SITE_CONTROLLER", siteId: string | null = SF) => [{
      delegatorId: "jordan", delegateId: "d", startsOn: new Date(startsOn), endsOn: new Date(endsOn), revokedAt,
      delegatorRoles: [{ userId: "jordan", role, siteId }],
    }];
    const c = po({ confidential: true });
    expect(canView(v("d", [], del("2026-12-10", "2026-12-20")), c, today)).toBe(true);
    expect(canView(v("d", [], del("2026-12-01", "2026-12-05")), c, today)).toBe(false);
    expect(canView(v("d", [], del("2026-12-10", "2026-12-20", new Date())), c, today)).toBe(false);
    expect(canView(v("d", [], del("2026-12-10", "2026-12-20", null, "DOA_ADMIN", null)), c, today)).toBe(false);
  });
});

describe("delegation dates use the company's local day", () => {
  it("a delegation ending today is still active at 8 pm Eastern (already tomorrow in UTC)", async () => {
    const { delegationActive } = await import("./sod");
    const d = { delegatorId: "a", delegateId: "b", startsOn: new Date("2026-12-10"), endsOn: new Date("2026-12-13"), revokedAt: null };
    expect(delegationActive(d, new Date("2026-12-14T01:00:00Z"))).toBe(true);
    expect(delegationActive(d, new Date("2026-12-14T06:00:00Z"))).toBe(false);
  });
});

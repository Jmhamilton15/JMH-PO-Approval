import { describe, expect, it } from "vitest";
import { validatePoInput, type PoInput } from "./po-service";

const ok: PoInput = {
  siteId: "s", vendorId: "v", glAccount: "6110", spendType: "INDIRECT", costCenter: "MAINT", justification: "Needed",
  lines: [{ qty: 1, uom: "EA", description: "Gloves", unitPrice: 10 }],
};
const line = (o: Partial<PoInput["lines"][number]>) => ({ ...ok, lines: [{ ...ok.lines[0], ...o }] });

describe("requisition input checks", () => {
  it("accepts a normal requisition", () => expect(validatePoInput(ok)).toEqual([]));
  it("rejects infinite or non-numeric quantities and prices", () => {
    expect(validatePoInput(line({ qty: Infinity })).length).toBeGreaterThan(0);
    expect(validatePoInput(line({ qty: NaN })).length).toBeGreaterThan(0);
    expect(validatePoInput(line({ unitPrice: Infinity })).length).toBeGreaterThan(0);
    expect(validatePoInput(line({ unitPrice: -1 })).length).toBeGreaterThan(0);
  });
  it("caps line count and text length", () => {
    expect(validatePoInput({ ...ok, lines: Array(101).fill(ok.lines[0]) })).toContain("At most 100 lines per requisition");
    expect(validatePoInput({ ...ok, justification: "x".repeat(4001) }).length).toBe(1);
  });
});

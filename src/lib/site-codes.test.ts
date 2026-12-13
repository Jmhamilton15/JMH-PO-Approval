import { describe, expect, it } from "vitest";
import { canEditSiteCodes, codeLabel, diffCodes, findCode, parseCodeList } from "./site-codes";

describe("parseCodeList", () => {
  it("reads CSV with a header and quoted commas", () => {
    const { rows, errors } = parseCodeList('GL account,Description\n6110,MRO supplies\n6120,"Repairs, misc"\n');
    expect(errors).toEqual([]);
    expect(rows).toEqual([{ code: "6110", description: "MRO supplies" }, { code: "6120", description: "Repairs, misc" }]);
  });
  it("reads tab-separated rows pasted from Excel and bare codes", () => {
    expect(parseCodeList("2 SHOP\tShop floor\r\nADMIN").rows).toEqual([{ code: "2 SHOP", description: "Shop floor" }, { code: "ADMIN", description: "" }]);
  });
  it("keeps a numeric first line", () => {
    expect(parseCodeList("1310,Raw materials").rows).toHaveLength(1);
  });
  it("flags duplicates and blank codes", () => {
    const { errors } = parseCodeList("6110,A\n6110,B\n,No code");
    expect(errors).toEqual(["Line 2: 6110 is listed twice", "Line 3: the code is blank"]);
  });
});

describe("findCode", () => {
  const list = [{ code: "6110", description: "MRO supplies" }, { code: "ADMIN", description: "" }];
  it("matches the code or the full label, any case", () => {
    expect(findCode(list, "6110")).toEqual(list[0]);
    expect(findCode(list, " 6110  mro supplies ")).toEqual(list[0]);
    expect(findCode(list, "admin")).toEqual(list[1]);
  });
  it("rejects anything not on the list", () => {
    expect(findCode(list, "6111")).toBeNull();
    expect(findCode(list, "")).toBeNull();
  });
  it("labels code and description", () => {
    expect(codeLabel(list[0])).toBe("6110 MRO supplies");
    expect(codeLabel(list[1])).toBe("ADMIN");
  });
});

describe("diffCodes", () => {
  it("lists added, removed and renamed codes", () => {
    expect(diffCodes([{ code: "A", description: "x" }, { code: "B", description: "" }], [{ code: "A", description: "y" }, { code: "C", description: "" }]))
      .toEqual({ added: ["C"], removed: ["B"], renamed: ["A"] });
  });
});

describe("canEditSiteCodes", () => {
  it("allows DOA admins anywhere and Site Controllers only at their own site", () => {
    expect(canEditSiteCodes({ roles: [{ role: "DOA_ADMIN", siteId: null }] }, "s1")).toBe(true);
    expect(canEditSiteCodes({ roles: [{ role: "SITE_CONTROLLER", siteId: "s1" }] }, "s1")).toBe(true);
    expect(canEditSiteCodes({ roles: [{ role: "SITE_CONTROLLER", siteId: "s2" }] }, "s1")).toBe(false);
    expect(canEditSiteCodes({ roles: [{ role: "BUYER", siteId: "s1" }] }, "s1")).toBe(false);
  });
});

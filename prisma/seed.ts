// Demo data. All people are fictional. Run with `npm run db:reset`.
import "dotenv/config";
import { createDelegation } from "../src/lib/admin-service";
import { audit } from "../src/lib/audit";
import { DoaConfig, FT_DOA_V5 } from "../src/lib/doa";
import { actOnPo, reclassifyPo, requestChange, requestInfo, submitPo } from "../src/lib/po-service";

import { prisma } from "../src/lib/db";

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function main() {
  if ((await prisma.user.count()) > 0) {
    console.log("Demo data already present; skipping seed.");
    return;
  }
  const sf = await prisma.site.create({
    data: { code: "3100", name: "Seneca Falls", bu: "Industrial Process", address: "ITT - Industrial Process\n240 Fall Street\nSeneca Falls, New York 13148" },
  });
  const s2 = await prisma.site.create({
    data: { code: "9100", name: "Sample Site (demo)", bu: "Industrial Process", address: "Sample Site\n100 Example Road\nAnytown, USA" },
  });

  const IP = "Industrial Process";
  const people: [string, string, [string, string | null, string?][]][] = [
    ["Pat Morgan", "Maintenance Planner, Seneca Falls", [["SITE_MEMBER", sf.id]]],
    ["Blake Turner", "Operations Manager, Seneca Falls", [["SITE_MEMBER", sf.id]]],
    ["Dana Brooks", "Buyer, Seneca Falls", [["BUYER", sf.id]]],
    ["Alex Rivera", "Buyer, Seneca Falls", [["BUYER", sf.id]]],
    ["Chris Patel", "Purchasing Manager, Seneca Falls", [["LOCAL_PURCHASING_MGR", sf.id], ["SITE_PURCHASING_MGR", sf.id]]],
    ["Jordan Lee", "Site Controller, Seneca Falls", [["SITE_CONTROLLER", sf.id], ["DOA_ADMIN", null]]],
    ["Sam Ortiz", "Plant Manager, Seneca Falls", [["PLANT_GM", sf.id]]],
    ["Kendall Ross", "Operations Director, Seneca Falls (extra reviewer)", [["SITE_REVIEWER", sf.id], ["SITE_MEMBER", sf.id]]],
    ["Riley Chen", "Project Engineer, Sample Site", [["SITE_MEMBER", s2.id]]],
    ["Taylor Kim", "Buyer, Sample Site", [["BUYER", s2.id]]],
    ["Morgan Diaz", "Purchasing Manager, Sample Site", [["LOCAL_PURCHASING_MGR", s2.id], ["SITE_PURCHASING_MGR", s2.id]]],
    ["Casey Nguyen", "Site Controller, Sample Site", [["SITE_CONTROLLER", s2.id]]],
    ["Drew Walker", "Plant Manager, Sample Site", [["PLANT_GM", s2.id]]],
    ["Avery Shah", "Regional Supply Chain Manager", [["REGIONAL_SCM", null]]],
    ["Emerson Clark", "Regional Controller", [["DOA_ADMIN", null]]],
    ["Jamie Foster", "BU CFO", [["BU_CFO", null, IP]]],
    ["Quinn Harper", "BU President", [["BU_PRESIDENT", null, IP]]],
    ["Robin Ellis", "FT CFO", [["FT_CFO", null]]],
    ["Logan Price", "FT President", [["FT_PRESIDENT", null]]],
    ["Harper Stone", "ITT CFO", [["ITT_CFO", null]]],
    ["Reese Monroe", "ITT CEO", [["ITT_CEO", null]]],
    ["Skyler Grant", "FT Legal Counsel", [["FT_LEGAL", null]]],
    ["Corporate Secretary", "Records Board of Directors approval", [["BOARD", null]]],
  ];
  const u: Record<string, { id: string; name: string; roles: { role: string }[] }> = {};
  for (const [name, title, roles] of people) {
    const user = await prisma.user.create({
      data: {
        name,
        title,
        email: `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`,
        roles: { create: roles.map(([role, siteId, bu]) => ({ role, siteId, bu: bu ?? null })) },
      },
    });
    u[name] = { id: user.id, name, roles: roles.map(([role]) => ({ role })) };
  }

  const config: DoaConfig = {
    ...FT_DOA_V5,
    sites: {
      // Seneca Falls also sends POs over $2,000 to an extra reviewer, who can hold them but not approve.
      "3100": { optionalRoles: ["LOCAL_PURCHASING_MGR", "SITE_PURCHASING_MGR"], limitOverrides: {}, reviewAbove: 2_000 },
      // Demo of a stricter local DOA: indirect controller limit lowered from $10,000 to $5,000.
      "9100": {
        optionalRoles: ["LOCAL_PURCHASING_MGR", "SITE_PURCHASING_MGR", "REGIONAL_SCM"],
        limitOverrides: { INDIRECT: { SITE_CONTROLLER: 5_000 } },
      },
    },
  };
  const v1 = await prisma.doaVersion.create({
    data: {
      versionNo: 1,
      status: "ACTIVE",
      config: config as object,
      changeNote: "Initial load of FT DOA Matrix v5 (18 May 2026)",
      proposedById: u["Jordan Lee"].id,
      reviewedById: u["Emerson Clark"].id,
      reviewedAt: new Date(),
    },
  });
  await prisma.$transaction(async (tx) => {
    await audit(tx, { actorId: u["Jordan Lee"].id, actor: "Jordan Lee", entity: "DoaVersion", entityId: v1.id, action: "DOA_PROPOSED", data: { versionNo: 1 } });
    await audit(tx, { actorId: u["Emerson Clark"].id, actor: "Emerson Clark", entity: "DoaVersion", entityId: v1.id, action: "DOA_ACTIVATED", data: { versionNo: 1 } });
  });

  // Sites don't share a chart of accounts. Seneca Falls has loaded its own GL account and cost center
  // lists, so its requesters pick from them; the sample site has no lists, so its requesters type freely.
  await prisma.siteCode.createMany({
    data: [
      ["GL", "1310", "Inventory - raw materials"],
      ["GL", "1320", "Inventory - purchased components"],
      ["GL", "6110", "MRO supplies"],
      ["GL", "6120", "Repairs and maintenance"],
      ["GL", "6150", "Safety supplies"],
      ["GL", "6210", "Outside services"],
      ["GL", "6320", "Legal fees"],
      ["CC", "2 SHOP", "Machine shop"],
      ["CC", "PROD-ASSY", "Production assembly"],
      ["CC", "MAINT", "Maintenance"],
      ["CC", "QUALITY", "Quality"],
      ["CC", "ADMIN", "Administration"],
    ].map(([kind, code, description]) => ({ siteId: sf.id, kind, code, description })),
  });
  const gl = {
    "1310": { glAccount: "1310 Inventory - raw materials", spendType: "DIRECT" },
    "1320": { glAccount: "1320 Inventory - purchased components", spendType: "DIRECT" },
    "6110": { glAccount: "6110 MRO supplies", spendType: "INDIRECT" },
    "6120": { glAccount: "6120 Repairs and maintenance", spendType: "INDIRECT" },
    "6320": { glAccount: "6320 Legal fees", spendType: "INDIRECT", isLegal: true },
  } as const;
  const ven = Object.fromEntries(
    await Promise.all(
      (
        [
          ["4915", "Fastenal", false],
          ["5001", "Precision Castings Co. (sample)", false],
          ["5002", "Northeast Steel Supply (sample)", false],
          ["5003", "Sample Law LLP", false],
          ["7001", "ITT affiliate (intercompany sample)", true],
        ] as const
      ).map(async ([number, name, isIntercompany]) => [number, await prisma.vendor.create({ data: { number, name, isIntercompany } })]),
    ),
  );

  // 1. The Fastenal requisition from the Excel template, with the total recomputed from the lines.
  const fastenal = await submitPo(u["Pat Morgan"], {
    siteId: sf.id,
    vendorId: ven["4915"].id,
    ...gl["6110"],
    costCenter: "2 SHOP",
    justification: "Need for Toshiba asset #5865 in 2 shop for hydraulic oil table, we are out. Thursday pick up in MN.",
    quoteRef: "133491",
    shipVia: "Customer pickup",
    lines: [{ qty: 2, uom: "DR", partNo: "99448902", description: "Mobil DTE 10 Excel 15 (Zinc Free) - 55 gallon drum", unitPrice: 3003.72 }],
  });
  await actOnPo(u["Chris Patel"], fastenal.id, "APPROVE", "Pricing checked against quote 133491");

  // 2. Direct castings raised by a buyer: a second buyer must sign the buyer level.
  const castings = await submitPo(u["Dana Brooks"], {
    siteId: sf.id,
    vendorId: ven["5001"].id,
    ...gl["1320"],
    costCenter: "PROD-ASSY",
    projectCode: "PRJ-3196-HOUSINGS",
    justification: "Q1 pump housing castings per supply agreement forecast.",
    paymentTerms: "Net 60",
    freightTerms: "FOB origin, prepaid and add",
    lines: [
      { qty: 400, uom: "EA", partNo: "C-3196-110", description: "3196 casing casting, ductile iron", unitPrice: 312.5 },
      { qty: 400, uom: "EA", partNo: "C-3196-210", description: "3196 back plate casting", unitPrice: 150 },
    ],
  });
  await actOnPo(u["Alex Rivera"], castings.id, "APPROVE", "");

  // 3. Same vendor and project at the sample site: the second PO is routed on the combined amount.
  const s2a = await submitPo(u["Riley Chen"], {
    siteId: s2.id,
    vendorId: ven["5002"].id,
    ...gl["1310"],
    costCenter: "S2-FAB",
    projectCode: "PRJ-S2-SKID",
    justification: "Plate steel for skid fabrication, phase 1.",
    lines: [{ qty: 20, uom: "TON", description: "A36 plate 1/2 in", unitPrice: 2000 }],
  });
  await actOnPo(u["Taylor Kim"], s2a.id, "APPROVE", "");
  await submitPo(u["Riley Chen"], {
    siteId: s2.id,
    vendorId: ven["5002"].id,
    ...gl["1310"],
    costCenter: "S2-FAB",
    projectCode: "PRJ-S2-SKID",
    justification: "Plate steel for skid fabrication, phase 2.",
    lines: [{ qty: 35, uom: "TON", description: "A36 plate 1/2 in", unitPrice: 2000 }],
  });

  // 4. Legal spend: normal indirect chain plus FT Legal. The purchasing manager has sent it back with a question.
  const legal = await submitPo(u["Blake Turner"], {
    siteId: sf.id,
    vendorId: ven["5003"].id,
    ...gl["6320"],
    costCenter: "ADMIN",
    justification: "Outside counsel review of a customer terms dispute.",
    confidential: true,
    lines: [{ qty: 1, uom: "LOT", description: "Legal review, fixed fee", unitPrice: 15000 }],
  });
  await requestInfo(u["Chris Patel"], legal.id, "Is the $15,000 the fixed-fee quote from November or the revised one? Please attach whichever applies.");

  // 5. Intercompany: stops at the Plant GM regardless of amount.
  await submitPo(u["Dana Brooks"], {
    siteId: sf.id,
    vendorId: ven["7001"].id,
    ...gl["1320"],
    costCenter: "PROD-ASSY",
    justification: "Intercompany purchase of impellers for customer order.",
    lines: [{ qty: 800, uom: "EA", partNo: "IMP-3196-8", description: "Impeller, CD4MCuN, 8 in", unitPrice: 500 }],
  });

  // 6. Fully approved, with the GM level signed by a delegate while the GM is away.
  await createDelegation(u["Sam Ortiz"], { delegateId: u["Blake Turner"].id, startsOn: day(-3), endsOn: day(14), reason: "Annual leave" });
  const repair = await submitPo(u["Pat Morgan"], {
    siteId: sf.id,
    vendorId: ven["4915"].id,
    ...gl["6120"],
    costCenter: "2 SHOP",
    justification: "Rebuild kit and seals for hydraulic press.",
    lines: [{ qty: 1, uom: "KIT", partNo: "HP-RBK-22", description: "Hydraulic press rebuild kit", unitPrice: 12450 }],
  });
  await actOnPo(u["Chris Patel"], repair.id, "APPROVE", "");
  await actOnPo(u["Jordan Lee"], repair.id, "APPROVE", "Budgeted in 2026 maintenance plan");
  await actOnPo(u["Kendall Ross"], repair.id, "APPROVE", "Checked with maintenance; this is the press we discussed");
  await actOnPo(u["Blake Turner"], repair.id, "APPROVE", "Approved under delegation from Sam Ortiz");
  // 6b. Change order on the approved repair PO: the price went up, so it re-routes at the new total.
  await requestChange(u["Pat Morgan"], repair.id, {
    reason: "Vendor found worn ram seals; added seal kit per revised quote",
    lines: [
      { qty: 1, uom: "KIT", partNo: "HP-RBK-22", description: "Hydraulic press rebuild kit", unitPrice: 12450 },
      { qty: 1, uom: "KIT", partNo: "HP-RSK-22", description: "Ram seal kit", unitPrice: 2500 },
    ],
  });

  // 7. Rejected.
  const rejected = await submitPo(u["Pat Morgan"], {
    siteId: sf.id,
    vendorId: ven["4915"].id,
    ...gl["6110"],
    costCenter: "2 SHOP",
    justification: "Shop vacuum.",
    splitReason: "Unrelated to the oil and press repair orders; separate need from a different area.",
    lines: [{ qty: 1, uom: "EA", description: "Shop vacuum, 16 gallon", unitPrice: 1850 }],
  });
  await actOnPo(u["Chris Patel"], rejected.id, "REJECT", "Use the vacuum on the MRO blanket order instead");

  // 8. Requester picked direct material for shop supplies; the buyer changed it to indirect, so it re-routed.
  const gloves = await submitPo(u["Pat Morgan"], {
    siteId: sf.id,
    vendorId: ven["4915"].id,
    glAccount: "1320 Inventory - purchased components",
    spendType: "DIRECT",
    costCenter: "2 SHOP",
    justification: "Cut-resistant gloves for the machining cell.",
    lines: [{ qty: 30, uom: "BX", partNo: "GLV-A4-L", description: "Cut level A4 gloves, large, box of 12", unitPrice: 96 }],
  });
  await actOnPo(u["Kendall Ross"], gloves.id, "APPROVE", "");
  await reclassifyPo(u["Alex Rivera"], gloves.id, { spendType: "INDIRECT", isLegal: false, comment: "PPE for the shop floor, not material that goes into product. Use GL 6110." });

  console.log("Seeded demo data.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

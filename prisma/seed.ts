// Demo data. All people are fictional. Run with `npm run db:reset`.
import { PrismaClient } from "@prisma/client";
import { createDelegation } from "../src/lib/admin-service";
import { requestVendor } from "../src/lib/vendor-service";
import { audit } from "../src/lib/audit";
import { DoaConfig, FT_DOA_V5 } from "../src/lib/doa";
import { actOnPo, requestChange, submitPo } from "../src/lib/po-service";

const prisma = new PrismaClient();

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function main() {
  if ((await prisma.user.count()) > 0) {
    // Existing demo database: only add demo people that later features need.
    if (!(await prisma.user.findUnique({ where: { email: "jesse.alvarez@example.com" } }))) {
      await prisma.user.create({
        data: { name: "Jesse Alvarez", title: "AP Supervisor (vendor master)", email: "jesse.alvarez@example.com", roles: { create: [{ role: "VENDOR_MASTER", siteId: null }] } },
      });
      console.log("Added demo Vendor Master.");
    }
    console.log("Demo data already present; skipping seed.");
    return;
  }
  const sf = await prisma.site.create({
    data: { code: "3100", name: "Seneca Falls", address: "ITT - Industrial Process\n240 Fall Street\nSeneca Falls, New York 13148" },
  });
  const s2 = await prisma.site.create({
    data: { code: "9100", name: "Sample Site (demo)", address: "Sample Site\n100 Example Road\nAnytown, USA" },
  });

  const people: [string, string, [string, string | null][]][] = [
    ["Pat Morgan", "Maintenance Planner, Seneca Falls", []],
    ["Blake Turner", "Operations Manager, Seneca Falls", []],
    ["Dana Brooks", "Buyer, Seneca Falls", [["BUYER", sf.id]]],
    ["Alex Rivera", "Buyer, Seneca Falls", [["BUYER", sf.id]]],
    ["Chris Patel", "Purchasing Manager, Seneca Falls", [["LOCAL_PURCHASING_MGR", sf.id], ["SITE_PURCHASING_MGR", sf.id]]],
    ["Jordan Lee", "Site Controller, Seneca Falls", [["SITE_CONTROLLER", sf.id], ["DOA_ADMIN", null]]],
    ["Sam Ortiz", "Plant Manager, Seneca Falls", [["PLANT_GM", sf.id]]],
    ["Riley Chen", "Project Engineer, Sample Site", []],
    ["Taylor Kim", "Buyer, Sample Site", [["BUYER", s2.id]]],
    ["Morgan Diaz", "Purchasing Manager, Sample Site", [["LOCAL_PURCHASING_MGR", s2.id], ["SITE_PURCHASING_MGR", s2.id]]],
    ["Casey Nguyen", "Site Controller, Sample Site", [["SITE_CONTROLLER", s2.id]]],
    ["Drew Walker", "Plant Manager, Sample Site", [["PLANT_GM", s2.id]]],
    ["Avery Shah", "Regional Supply Chain Manager", [["REGIONAL_SCM", null]]],
    ["Emerson Clark", "Regional Controller", [["DOA_ADMIN", null]]],
    ["Jamie Foster", "BU CFO", [["BU_CFO", null]]],
    ["Quinn Harper", "BU President", [["BU_PRESIDENT", null]]],
    ["Robin Ellis", "FT CFO", [["FT_CFO", null]]],
    ["Logan Price", "FT President", [["FT_PRESIDENT", null]]],
    ["Harper Stone", "ITT CFO", [["ITT_CFO", null]]],
    ["Reese Monroe", "ITT CEO", [["ITT_CEO", null]]],
    ["Skyler Grant", "FT Legal Counsel", [["FT_LEGAL", null]]],
    ["Corporate Secretary", "Records Board of Directors approval", [["BOARD", null]]],
    ["Jesse Alvarez", "AP Supervisor (vendor master)", [["VENDOR_MASTER", null]]],
  ];
  const u: Record<string, { id: string; name: string; roles: { role: string }[] }> = {};
  for (const [name, title, roles] of people) {
    const user = await prisma.user.create({
      data: {
        name,
        title,
        email: `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`,
        roles: { create: roles.map(([role, siteId]) => ({ role, siteId })) },
      },
    });
    u[name] = { id: user.id, name, roles: roles.map(([role]) => ({ role })) };
  }

  const config: DoaConfig = {
    ...FT_DOA_V5,
    sites: {
      "3100": { optionalRoles: ["LOCAL_PURCHASING_MGR", "SITE_PURCHASING_MGR"], limitOverrides: {} },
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

  const gl = Object.fromEntries(
    await Promise.all(
      (
        [
          ["1310", "Inventory - raw materials", "DIRECT", false],
          ["1320", "Inventory - purchased components", "DIRECT", false],
          ["6110", "MRO supplies", "INDIRECT", false],
          ["6120", "Repairs and maintenance", "INDIRECT", false],
          ["6310", "Professional services - consulting", "INDIRECT", false],
          ["6320", "Legal fees", "INDIRECT", true],
        ] as const
      ).map(async ([number, name, spendType, isLegal]) => [number, await prisma.glAccount.create({ data: { number, name, spendType, isLegal } })]),
    ),
  );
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

  // A vendor request waiting for the Vendor Master.
  await requestVendor(u["Dana Brooks"], {
    number: "5004", name: "Finger Lakes Machining (sample)", isIntercompany: false,
    address: "12 Sample Lane, Geneva, NY", taxId: "", reason: "Second source for 3196 back plate machining",
  });

  // 1. The Fastenal requisition from the Excel template, with the total recomputed from the lines.
  const fastenal = await submitPo(u["Pat Morgan"], {
    siteId: sf.id,
    vendorId: ven["4915"].id,
    glAccountId: gl["6110"].id,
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
    glAccountId: gl["1320"].id,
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
    glAccountId: gl["1310"].id,
    costCenter: "S2-FAB",
    projectCode: "PRJ-S2-SKID",
    justification: "Plate steel for skid fabrication, phase 1.",
    lines: [{ qty: 20, uom: "TON", description: "A36 plate 1/2 in", unitPrice: 2000 }],
  });
  await actOnPo(u["Taylor Kim"], s2a.id, "APPROVE", "");
  await submitPo(u["Riley Chen"], {
    siteId: s2.id,
    vendorId: ven["5002"].id,
    glAccountId: gl["1310"].id,
    costCenter: "S2-FAB",
    projectCode: "PRJ-S2-SKID",
    justification: "Plate steel for skid fabrication, phase 2.",
    lines: [{ qty: 35, uom: "TON", description: "A36 plate 1/2 in", unitPrice: 2000 }],
  });

  // 4. Legal spend: normal indirect chain plus FT Legal.
  await submitPo(u["Blake Turner"], {
    siteId: sf.id,
    vendorId: ven["5003"].id,
    glAccountId: gl["6320"].id,
    costCenter: "ADMIN",
    justification: "Outside counsel review of a customer terms dispute.",
    lines: [{ qty: 1, uom: "LOT", description: "Legal review, fixed fee", unitPrice: 15000 }],
  });

  // 5. Intercompany: stops at the Plant GM regardless of amount.
  await submitPo(u["Dana Brooks"], {
    siteId: sf.id,
    vendorId: ven["7001"].id,
    glAccountId: gl["1320"].id,
    costCenter: "PROD-ASSY",
    justification: "Intercompany purchase of impellers for customer order.",
    lines: [{ qty: 800, uom: "EA", partNo: "IMP-3196-8", description: "Impeller, CD4MCuN, 8 in", unitPrice: 500 }],
  });

  // 6. Fully approved, with the GM level signed by a delegate while the GM is away.
  await createDelegation(u["Sam Ortiz"], { delegateId: u["Blake Turner"].id, startsOn: day(-3), endsOn: day(14), reason: "Annual leave" });
  const repair = await submitPo(u["Pat Morgan"], {
    siteId: sf.id,
    vendorId: ven["4915"].id,
    glAccountId: gl["6120"].id,
    costCenter: "2 SHOP",
    justification: "Rebuild kit and seals for hydraulic press.",
    lines: [{ qty: 1, uom: "KIT", partNo: "HP-RBK-22", description: "Hydraulic press rebuild kit", unitPrice: 12450 }],
  });
  await actOnPo(u["Chris Patel"], repair.id, "APPROVE", "");
  await actOnPo(u["Jordan Lee"], repair.id, "APPROVE", "Budgeted in 2026 maintenance plan");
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
    glAccountId: gl["6110"].id,
    costCenter: "2 SHOP",
    justification: "Shop vacuum.",
    splitReason: "Unrelated to the oil and press repair orders; separate need from a different area.",
    lines: [{ qty: 1, uom: "EA", description: "Shop vacuum, 16 gallon", unitPrice: 1850 }],
  });
  await actOnPo(u["Chris Patel"], rejected.id, "REJECT", "Use the vacuum on the MRO blanket order instead");

  console.log("Seeded demo data.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

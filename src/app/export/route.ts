import { csvResponse, posToCsv } from "@/lib/csv";

export const dynamic = "force-dynamic";

export async function GET() {
  return csvResponse(await posToCsv({ status: "APPROVED" }), `approved-pos-${new Date().toISOString().slice(0, 10)}.csv`);
}

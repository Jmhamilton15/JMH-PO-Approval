import { runReminders } from "@/lib/notify";

export const dynamic = "force-dynamic";

// Called once a day by the scheduled GitHub Action (.github/workflows/reminders.yml).
async function handle(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!secret || given !== secret) return new Response("Unauthorized", { status: 401 });
  return Response.json(await runReminders());
}
export const GET = handle;
export const POST = handle;

# PO Approval (prototype)

A web prototype that replaces the Excel purchase requisition with an approval workflow routed by the
Flow Technologies Delegation of Authority (DOA Matrix v5, 18 May 2026). Built to show IT and leadership
how the process would work. It runs on sample data with fictional people.

## What it does

- **Requisition entry** based on the current "Requisition on Purchasing Department" form, plus GL account,
  cost center (both free text, since sites don't share a chart of accounts) and project code. Line totals and the PO total are always calculated by the server.
- **DOA routing.** The requester picks direct material or indirect (and ticks legal services
  when it applies). The first approver must confirm that choice; if they change it, the PO re-routes under the
  other DOA and the change is logged. A PO needs every role
  whose limit is below the amount, plus every role at the first limit that covers it (shared limits all
  approve). Over $10M adds the Board. Approvals are sequential, lowest level first.
- **DOA special rules:** intercompany POs stop at the Plant / General Manager; legal spend adds FT Legal;
  direct material POs to the same vendor for the same project are combined for routing.
- **Per-site settings:** optional ("if applicable") roles per site, and stricter local limits. A local limit
  can only be lower than the FT limit.
- **Delegation** with named delegate, date range and reason, replacing the letter or e-mail the DOA requires.
  Approvals made by a delegate are recorded as "X on behalf of Y".
- **Change orders** on approved POs, by the requester or a site buyer. A change that only lowers quantities or
  removes lines at approved prices applies immediately and is logged. Anything else (increase, price change, new
  or swapped item) re-routes through the DOA at the new total, and the PO keeps its approved terms until then.
  The PO number gains a revision (rev 1, rev 2...), and before and after lines are kept for every change.
- **Split-purchase check.** When other POs to the same vendor at the same site in the last 30 days would,
  together, need a higher approver than the new PO alone, the requester must explain why they are separate.
  The flag and explanation are shown to every approver and kept on the PO.
- **New vendor flag.** A requester can enter a vendor that isn't set up yet; the PO is flagged NEW VENDOR for
  every approver, on the printout and in the CSV. Vendor approval and setup stay outside this app.
- **Audit reports** (CSV, date filters): approval history, exceptions (splits, new vendors, change orders,
  rejections, delegate approvals), user access list, access changes, DOA change history, and the full hash-chained
  audit log. DOA Administrators record each quarterly access review, which saves a snapshot of all role holders.
- **Email notifications** through Resend: approvers are emailed when a PO reaches them (delegates included),
  requesters hear about approvals, rejections and change decisions, and the original final approver is told
  about reductions. Daily reminders from 2 business days, escalation to the next approver and Site Controller at
  5. Every email is kept in the Outbox page.
- **Insights dashboard**: open approvals and their value, aging against the reminder and escalation thresholds,
  oldest waiting POs, median time to approve, rejection rate, approved spend by site, and each approver's response time.
- **Attachments** such as quotes and specs, added when the requisition is raised or while it is pending
  (by the requester or the approver it is waiting on). Up to 10 MB per file; PDF, image, Office, CSV, text and
  e-mail files only. Files are always downloaded, never shown inline.
- **Printable PO** in the current form's layout with the full electronic approval record, and **CSV export**
  of approved POs (one row per line) for keying or loading into the ERP.

## SOX controls built in

| Control | How the prototype enforces it |
|---|---|
| No self-approval | The requester cannot approve any level of their own PO, including as a delegate. |
| Segregation of duties | One person can sign only one level of a PO. |
| Authorisation limits | Route computed from the active DOA version at submission and stored with the PO. |
| Classification | The requester picks direct or indirect; the first approver confirms or changes it (with a reason), and the "Direct material classification review" report lists every direct or reclassified PO for periodic review. |
| Audit trail | Every action is logged. The database rejects UPDATE, DELETE and TRUNCATE on the log, and each event is SHA-256 hash-chained to the previous one. The Audit trail page verifies the chain. |
| DOA change control | Limit changes are proposed as a new version and only take effect after a **different** DOA Administrator approves (maker-checker). Full version history kept. |
| Questions before approval | An approver can send a PO back with a question instead of rejecting it. Approval pauses (reminders stop) until the requester answers, then returns to the same step. Questions, answers and any files added are in the audit trail; the PO's lines can't change this way. |
| Site setup | Adding or changing a site (name, BU, optional roles, stricter local limits) goes through the same maker-checker as a DOA change. Local limits can only be lower than the FT DOA. |
| BU scoping | BU CFO and BU President are granted for one business unit and approve only at that BU's sites, including through a delegation. |
| PO visibility | People see POs for their own site (site roles, or the new "Site member" role for requesters), BU roles see their BU, company-wide roles see all sites. A PO marked **Confidential** is visible only to its requester, the people on its approval chain, their active delegates and DOA Administrators. Pages, files, print, CSV exports, reports, the audit trail and the email outbox all follow the same rule. |
| Access changes | Granting or removing an approval role is requested by one DOA Administrator and applied only after a different one approves. Neither can be the person whose access changes. Full history kept. |
| Change control on POs | Increases re-route at the full new total, so a PO can't be approved low and raised later. The person who raised a change can't approve it. |
| Split purchases | Likely splits are flagged at submission, need a written reason, and are visible to approvers and in the audit log. |
| Supporting evidence | Attachments cannot be changed or deleted (database trigger), and each file's SHA-256 fingerprint is in the audit log. |
| Delegation evidence | Delegations are recorded with dates and reason, and can be revoked. |

## What production would still need

- Company sign-in (SSO, e.g. Microsoft Entra ID) instead of the demo role switcher, and role assignments fed from HR / org data.
- IT general controls: an IT owner, access reviews, change management on the code, backups, environment separation.
- ERP integration (or confirmation that SAP ONE workflow covers the site), and vendor master data from the ERP.
- Attachments in object storage (e.g. S3 or Azure Blob) instead of the database, with virus scanning.
- E-mail notifications and reminders (re-approval on increase).
- An admin screen for vendors (seeded data only today).

## Run it locally

Needs Node 20+ and PostgreSQL.

```bash
cp .env.example .env          # set DATABASE_URL to an empty Postgres database
npm install
npm run db:push               # create tables, sequences and the audit-log guard
npm run db:seed               # load demo sites, people, vendors and sample POs
npm run dev                   # http://localhost:3000
npm test                      # DOA routing and segregation-of-duties tests
```

`npm run db:reset` drops and reloads the demo database. Only point it at a throwaway database.

## Host it for a demo (Render)

`render.yaml` is a Render Blueprint that creates a free web service and a free Postgres database.
In Render choose **New > Blueprint**, pick this repository, and apply. On each start the app updates the
schema and loads the demo data if the database is empty.

Attachments are stored in the database, so they survive restarts on the free tier, but they count toward its 1 GB limit.

Free tier limits: the app sleeps after 15 minutes without traffic and takes about a minute to wake, and the
free database expires 30 days after creation (upgrade it to keep the data).

## Email notifications

1. Sign up at resend.com with the address that should receive demo emails, then create an API key.
2. In Render, open the po-approval service, go to **Environment**, and add:
   - `RESEND_API_KEY`: the key from Resend
   - `EMAIL_REDIRECT_TO`: your address (every demo email goes here, marked with who it was for)
   - `APP_TIMEZONE` (optional, default `America/New_York`): the local day used for delegation start and end dates
   - `CRON_SECRET`: any long random string
3. For daily reminders, add two GitHub repository secrets (Settings > Secrets and variables > Actions):
   `APP_URL` (your Render link) and `CRON_SECRET` (same value as in Render). The "Approval reminders"
   workflow then runs every weekday at 8 AM New York time; you can also run it from the Actions tab.

Without Resend, emails are still recorded in the Outbox. Resend's free plan sends only to your own address
until a company domain is verified, which is why demo emails are redirected. Optional: `EMAIL_FROM`,
`REMIND_AFTER_DAYS` (default 2), `ESCALATE_AFTER_DAYS` (default 5), `APP_URL` for links in emails.

## Demo walkthrough

Use **Acting as** in the header to switch people.

1. **Jordan Lee** (Site Controller, Seneca Falls): the Fastenal hydraulic oil order ($6,007.44) is waiting.
   Approve it and it gets a PO number. The Excel version of this order showed $6,006.14; the app computes $6,007.44.
2. **Pat Morgan**: raise a new requisition and watch the route preview change as the amount and type of purchase change.
3. **Dana Brooks** (Buyer): open the intercompany PO you raised and see that you cannot approve it.
4. **Riley Chen**'s second steel order at the sample site is routed on $110,000, the total with the first order on the same project.
5. **Jordan Lee** proposes a DOA change on the DOA matrix page, then **Emerson Clark** approves it.
6. **Jordan Lee** adds a person on People & roles and requests a role for them, then **Emerson Clark** approves it.
7. **Jordan Lee** adds a site on the Sites page (BU, optional roles, a stricter local limit), then **Emerson Clark** approves it on the DOA matrix page. The site is then available on new requisitions and role grants.
7. **Audit trail** shows every step and confirms the hash chain is intact.

## Confirmed design decisions

Confirmed by the site controller on 13 Dec 2026:

- Site 3100 is Seneca Falls. Its purchasing manager holds both the Local Purchasing Manager (direct) and Site Purchasing Manager (indirect) roles. It has no Regional Supply Chain Manager.
- The Board step is not added for intercompany POs (the intercompany footnote caps approval at the Plant GM).
- Approvals are sequential, lowest limit first. Roles that share a limit approve one after the other.

Still open: POs under an approved capital PAR are out of scope for this version.

## Project layout

- `src/lib/doa.ts` – DOA matrix and routing engine (pure, unit tested)
- `src/lib/sod.ts` – who may act on a step (self-approval, one signature per person, delegation)
- `src/lib/po-service.ts` – submit, approve, reject, withdraw
- `src/lib/admin-service.ts` – DOA change control and delegations
- `src/lib/audit.ts` – hash-chained audit log
- `prisma/schema.prisma`, `prisma/setup.sql`, `prisma/seed.ts` – database and demo data

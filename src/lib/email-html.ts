// Branded HTML for notification emails. Table layout and inline styles only, so it renders the same in
// Outlook, Gmail and phone mail apps. Pure so it can be unit tested and previewed.

export interface EmailParts {
  kind: string;
  subject: string;
  firstName: string;
  /** Plain-text lines. The first is the lead sentence; labelled lines ("Reason: …") and flags get their own blocks. */
  lines: string[];
  /** PO summary shown as a table. */
  facts?: [string, string][];
  link: string;
  appUrl: string;
}

const BLUE = "#407CCA";
const INK = "#1F2A37";
const SLATE = "#5B6573";
const LINE = "#E4E8EF";

const BADGES: Record<string, { label: string; bg: string; fg: string; cta: string }> = {
  APPROVAL_NEEDED: { label: "Action needed", bg: "#E8F0FB", fg: "#2F63A8", cta: "Review and approve" },
  REVIEW_NEEDED: { label: "Review needed", bg: "#E8F0FB", fg: "#2F63A8", cta: "Review the PO" },
  INFO_PROVIDED: { label: "Answer received", bg: "#E8F0FB", fg: "#2F63A8", cta: "Review and approve" },
  REMINDER: { label: "Reminder", bg: "#FFF4E0", fg: "#9A5B00", cta: "Review and approve" },
  ESCALATION: { label: "Escalation", bg: "#FDECEC", fg: "#B42318", cta: "Open the PO" },
  INFO_REQUESTED: { label: "Question for you", bg: "#FFF4E0", fg: "#9A5B00", cta: "Answer the question" },
  RECLASSIFIED: { label: "Reclassified", bg: "#FFF4E0", fg: "#9A5B00", cta: "Open the PO" },
  APPROVED: { label: "Approved", bg: "#E7F6EC", fg: "#1E7B3E", cta: "Open the PO" },
  CHANGE_APPROVED: { label: "Change approved", bg: "#E7F6EC", fg: "#1E7B3E", cta: "Open the PO" },
  REJECTED: { label: "Rejected", bg: "#FDECEC", fg: "#B42318", cta: "Open the PO" },
  CHANGE_REJECTED: { label: "Change rejected", bg: "#FDECEC", fg: "#B42318", cta: "Open the PO" },
  REDUCTION: { label: "For information", bg: "#EEF0F3", fg: SLATE, cta: "Open the PO" },
};
const DEFAULT_BADGE = { label: "Update", bg: "#EEF0F3", fg: SLATE, cta: "Open the PO" };

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const LABELLED = /^(Reason|Question|Answer|Justification|Change):\s*([\s\S]*)$/;
const isFlag = (l: string) => /^(Flagged|The requester classified|If the approver is away)/.test(l);

function block(line: string): string {
  const m = line.match(LABELLED);
  if (m)
    return `<tr><td style="padding:0 0 14px 0"><div style="border-left:3px solid ${BLUE};background:#F4F6FA;padding:10px 14px;border-radius:0 8px 8px 0">
<div style="font:700 11px Arial,sans-serif;letter-spacing:.06em;text-transform:uppercase;color:${SLATE};margin-bottom:4px">${esc(m[1])}</div>
<div style="font:15px/1.5 Arial,sans-serif;color:${INK};white-space:pre-wrap">${esc(m[2] || "(none given)")}</div></div></td></tr>`;
  if (isFlag(line))
    return `<tr><td style="padding:0 0 10px 0"><div style="background:#FFF8EB;border:1px solid #F5DDB0;border-radius:8px;padding:10px 14px;font:14px/1.45 Arial,sans-serif;color:#7A4A00">&#9888;&#xFE0E;&nbsp; ${esc(line)}</div></td></tr>`;
  return `<tr><td style="padding:0 0 14px 0;font:15px/1.55 Arial,sans-serif;color:${INK}">${esc(line)}</td></tr>`;
}

/** Where the demo banner goes; filled in at send time when emails are redirected. */
export const DEMO_SLOT = "<!--DEMO-->";
export const demoBanner = (who: string) =>
  `<tr><td style="padding:0 0 12px 0"><div style="border:1px dashed #8CB0DF;border-radius:8px;padding:8px 12px;font:12px Arial,sans-serif;color:#2F63A8">Demo: this email was meant for <b>${esc(who)}</b>.</div></td></tr>`;

export function renderEmailHtml(p: EmailParts, demoFor?: string): string {
  const b = BADGES[p.kind] ?? DEFAULT_BADGE;
  const [lead, ...rest] = p.lines;
  const facts = p.facts ?? [];
  const factRows = facts
    .map(([k, v], i) => {
      const amount = k === "Amount";
      return `<tr><td style="padding:9px 0;${i ? `border-top:1px solid ${LINE};` : ""}font:13px Arial,sans-serif;color:${SLATE};width:38%;vertical-align:top">${esc(k)}</td>
<td style="padding:9px 0;${i ? `border-top:1px solid ${LINE};` : ""}font:${amount ? "700 18px" : "600 14px"} Arial,sans-serif;color:${INK};text-align:right">${esc(v)}</td></tr>`;
    })
    .join("");
  const demo = demoFor ? demoBanner(demoFor) : DEMO_SLOT;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(p.subject)}</title></head>
<body style="margin:0;padding:0;background:#F4F6FA">
<div style="display:none;max-height:0;overflow:hidden">${esc(lead ?? "")}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6FA"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
${demo}
<tr><td style="padding:4px 4px 16px 4px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td><img src="${esc(p.appUrl)}/logo_color.png" alt="Goulds Pumps" height="34" style="display:block;height:34px;width:auto;border:0"></td>
    <td align="right" style="font:italic 14px Georgia,serif;color:${SLATE}">Purchase approvals</td>
  </tr></table>
</td></tr>
<tr><td style="background:#FFFFFF;border:1px solid ${LINE};border-radius:14px;padding:28px 28px 24px 28px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr><td style="padding:0 0 14px 0"><span style="display:inline-block;background:${b.bg};color:${b.fg};font:700 12px Arial,sans-serif;letter-spacing:.04em;padding:5px 10px;border-radius:999px">${esc(b.label)}</span></td></tr>
    <tr><td style="padding:0 0 18px 0;font:700 21px/1.3 Arial,sans-serif;color:${INK}">${esc(p.subject)}</td></tr>
    <tr><td style="padding:0 0 10px 0;font:15px Arial,sans-serif;color:${INK}">Hi ${esc(p.firstName)},</td></tr>
    ${lead ? block(lead) : ""}
    ${facts.length ? `<tr><td style="padding:4px 0 18px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${LINE};border-radius:10px;padding:4px 16px">${factRows}</table></td></tr>` : ""}
    ${rest.map(block).join("")}
    <tr><td style="padding:8px 0 6px 0">
      <a href="${esc(p.link)}" style="display:inline-block;background:${BLUE};color:#FFFFFF;font:700 15px Arial,sans-serif;text-decoration:none;padding:13px 24px;border-radius:9px">${esc(b.cta)} &rarr;</a>
    </td></tr>
    <tr><td style="padding:10px 0 0 0;font:12px Arial,sans-serif;color:${SLATE}">Or open this link: <a href="${esc(p.link)}" style="color:${BLUE};word-break:break-all">${esc(p.link)}</a></td></tr>
  </table>
</td></tr>
<tr><td style="padding:16px 8px 0 8px;font:12px/1.5 Arial,sans-serif;color:#8A93A2;text-align:center">
  Approvals follow the Flow Technologies Delegation of Authority. Every action is recorded in the audit trail.<br>Approve or reject in the app. Replies to this email are not read.
</td></tr>
</table></td></tr></table></body></html>`;
}

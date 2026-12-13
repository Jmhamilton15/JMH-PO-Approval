import { describe, expect, it } from "vitest";
import { DEMO_SLOT, renderEmailHtml } from "./email-html";

const base = { kind: "APPROVAL_NEEDED", subject: "Approval needed: REQ-1", firstName: "Chris", link: "https://app/po/1", appUrl: "https://app" };

describe("email HTML", () => {
  it("escapes everything users typed", () => {
    const h = renderEmailHtml({ ...base, lines: ["Lead", "Justification: <script>x</script> & more"], facts: [["Vendor", "A&B <Co>"]] });
    expect(h).not.toContain("<script>");
    expect(h).toContain("&lt;script&gt;");
    expect(h).toContain("A&amp;B &lt;Co&gt;");
  });
  it("leaves a slot for the demo banner and a button to the PO", () => {
    const h = renderEmailHtml({ ...base, lines: ["Lead"] });
    expect(h).toContain(DEMO_SLOT);
    expect(h).toContain('href="https://app/po/1"');
    expect(h).toContain("Review and approve");
  });
});

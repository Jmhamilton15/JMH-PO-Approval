import { createHash } from "node:crypto";
import { audit } from "./audit";
import { Tx } from "./db";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES_PER_UPLOAD = 5;

/** Common business documents only. HTML, SVG and executables are refused. */
const ALLOWED = /\.(pdf|png|jpe?g|gif|webp|tiff?|docx?|xlsx?|xls|csv|txt|msg|eml|pptx?)$/i;

export interface UploadFile {
  name: string;
  type: string;
  bytes: Buffer;
}

export function attachmentProblems(files: UploadFile[]): string[] {
  const errs: string[] = [];
  if (files.length > MAX_FILES_PER_UPLOAD) errs.push(`Attach at most ${MAX_FILES_PER_UPLOAD} files at a time`);
  for (const f of files) {
    if (!ALLOWED.test(f.name)) errs.push(`${f.name}: file type not allowed (use PDF, image, Office, CSV, text or e-mail files)`);
    if (f.bytes.length > MAX_FILE_BYTES) errs.push(`${f.name}: larger than 10 MB`);
    if (!f.bytes.length) errs.push(`${f.name}: file is empty`);
  }
  return errs;
}

export async function fromFormData(form: FormData, key = "files"): Promise<UploadFile[]> {
  const out: UploadFile[] = [];
  for (const v of form.getAll(key)) {
    if (typeof v === "string" || !v.size) continue;
    out.push({ name: v.name, type: v.type || "application/octet-stream", bytes: Buffer.from(await v.arrayBuffer()) });
  }
  return out;
}

export async function storeAttachments(tx: Tx, actor: { id: string; name: string }, poId: string, reqNumber: string, files: UploadFile[]) {
  for (const f of files) {
    const sha256 = createHash("sha256").update(f.bytes).digest("hex");
    const a = await tx.attachment.create({
      data: { poId, fileName: f.name.slice(0, 200), contentType: f.type, size: f.bytes.length, sha256, data: new Uint8Array(f.bytes), uploadedById: actor.id },
      select: { id: true },
    });
    await audit(tx, {
      actorId: actor.id,
      actor: actor.name,
      entity: "PurchaseOrder",
      entityId: poId,
      action: "ATTACHMENT_ADDED",
      data: { reqNumber, attachmentId: a.id, fileName: f.name, size: f.bytes.length, sha256 },
    });
  }
}

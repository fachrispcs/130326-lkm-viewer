import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";

const APP_URL = "http://127.0.0.1:3005";
const PDF_PATH = "R4.pdf";
const MAX_RENDER_PAGES = 12;
const PDF_RENDER_SCALE = 1.4;

function base64urlUtf8(value) {
  return Buffer.from(value, "utf8").toString("base64url");
}

function signPayload(payload, secret) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function buildSessionCookie() {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret) {
    throw new Error("AUTH_SECRET tidak ditemukan di environment.");
  }

  const session = {
    user: {
      sub: "local-script",
      name: "Local Script",
      email: "local-script@pcsindonesia.co.id",
      preferredUsername: "local-script",
    },
    expiresAt: Date.now() + 60 * 60 * 1000,
  };

  const payload = base64urlUtf8(JSON.stringify(session));
  const signature = signPayload(payload, secret);
  return `lkm_auth_session=${payload}.${signature}`;
}

async function renderPdfToPngFiles(pdfPath) {
  const pdfBuffer = await readFile(pdfPath);
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
  });

  const document = await loadingTask.promise;
  const pageCount = Math.min(document.numPages, MAX_RENDER_PAGES);
  const files = [];

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await document.getPage(pageNumber);
    const viewport = page.getViewport({ scale: PDF_RENDER_SCALE });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext("2d");

    await page.render({
      canvas,
      canvasContext: context,
      viewport,
    }).promise;

    const pngBuffer = await canvas.encode("png");
    const blob = new Blob([pngBuffer], { type: "image/png" });
    files.push(new File([blob], `page-${pageNumber}.png`, { type: "image/png" }));
    page.cleanup();
  }

  await loadingTask.destroy();
  return files;
}

async function main() {
  const receiptImages = await renderPdfToPngFiles(PDF_PATH);
  const form = new FormData();
  for (const file of receiptImages) {
    form.append("receiptImages", file);
  }

  const response = await fetch(`${APP_URL}/api/parse-pdf`, {
    method: "POST",
    headers: {
      cookie: buildSessionCookie(),
    },
    body: form,
  });

  const body = await response.json();
  if (!response.ok) {
    console.error("API error status:", response.status);
    console.error(JSON.stringify(body, null, 2));
    process.exit(1);
  }

  const ruleResults = body?.validation?.ruleResults || [];
  const rule = ruleResults.find((item) => item.ruleCode === "R4_QRIS_REQUIRES_KEYWORD");
  if (!rule) {
    console.error("Rule R4_QRIS_REQUIRES_KEYWORD tidak ditemukan.");
    process.exit(1);
  }

  console.log(JSON.stringify({
    ruleCode: rule.ruleCode,
    passed: rule.passed,
    reason: rule.reason,
    evidence: rule.evidence,
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

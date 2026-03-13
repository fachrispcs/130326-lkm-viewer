"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import Image from "next/image";

type ApiResponse = {
  source: "upload";
  parseMode?: string;
  pageCount: number;
  textLength: number;
  ocrText?: string;
  result: Record<string, unknown>;
  validation?: {
    status: "VALID" | "TIDAK_VALID";
    score: number;
    summary: string;
    ruleResults: Array<{
      ruleCode: string;
      title: string;
      passed: boolean;
      reason: string;
      evidence: Record<string, unknown>;
    }>;
  };
};

type PdfConversionResult = {
  imageFiles: File[];
  pageTexts: string[];
};

function deriveOcrText(result: Record<string, unknown>): string {
  const directSample = result.rawTextSample;
  if (typeof directSample === "string" && directSample.trim()) {
    return directSample.trim();
  }

  const maybeRetrievedData = result.retrievedData;
  if (!maybeRetrievedData || typeof maybeRetrievedData !== "object") {
    return "";
  }

  const retrievedData = maybeRetrievedData as Record<string, unknown>;
  const textParts: string[] = [];

  const fromArray = (value: unknown) => {
    if (!Array.isArray(value)) return;
    value.forEach((entry) => {
      if (!entry || typeof entry !== "object") return;
      const item = entry as Record<string, unknown>;
      const raw = item.rawOcrText;
      if (typeof raw === "string" && raw.trim()) {
        textParts.push(raw.trim());
      }
    });
  };

  fromArray(retrievedData.receiptPurchase);
  fromArray(retrievedData.strukRefundQr);
  fromArray(retrievedData.strukVoidBrizzi);

  return textParts.join("\n\n").trim();
}

const SESSION_STORAGE_KEY = "openai_api_key";
const MAX_RENDER_PAGES = 12;
const PDF_RENDER_SCALE = 1.4;

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Gagal mengubah halaman PDF menjadi image."));
        return;
      }
      resolve(blob);
    }, "image/png");
  });
}

async function convertPdfToImagesInBrowser(file: File): Promise<PdfConversionResult> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  (
    pdfjs as unknown as { GlobalWorkerOptions: { workerSrc: string } }
  ).GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
  const pdfBuffer = await file.arrayBuffer();

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
  } as unknown as Parameters<typeof pdfjs.getDocument>[0]);

  const pdfDocument = await loadingTask.promise;
  const pageCount = Math.min(pdfDocument.numPages, MAX_RENDER_PAGES);
  const imageFiles: File[] = [];
  const pageTexts: string[] = [];

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await pdfDocument.getPage(pageNumber);
    const textContent = await page.getTextContent();
    const pageText = textContent.items
      .map((item) => {
        const candidate = item as { str?: unknown };
        return typeof candidate.str === "string" ? candidate.str : "";
      })
      .filter(Boolean)
      .join(" ");
    pageTexts.push(pageText);

    const viewport = page.getViewport({ scale: PDF_RENDER_SCALE });

    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Gagal membuat canvas context di browser.");
    }

    await page.render({
      canvas,
      canvasContext: context,
      viewport,
    }).promise;

    const blob = await canvasToPngBlob(canvas);
    const imageFile = new File([blob], `page-${pageNumber}.png`, {
      type: "image/png",
    });

    imageFiles.push(imageFile);
    page.cleanup();
  }

  await loadingTask.destroy();
  return { imageFiles, pageTexts };
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .flatMap((entry) => toStringArray(entry))
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return [String(value)];
  }

  return [];
}

function buildRuleKeywords(
  ruleCode: string,
  evidence: Record<string, unknown>,
): string[] {
  const baseKeywordsByRule: Record<string, string[]> = {
    R1_TID_MATCH: ["terminal id", "tid", "data merchant"],
    R2_CARD_RP6_OR_EXCEPTION: ["sale", "amount", "qris", "brizzi", "rp6", "6"],
    R3_PERIOD_CURRENT_MONTH: ["date", "tanggal", "sale", "time"],
    R4_QRIS_REQUIRES_KEYWORD: ["qris", "jarak jauh", "remote", "online", "keterangan"],
    R5_BRIZZI_ONLY_REQUIRES_KEYWORD: ["brizzi", "saldo", "jarak jauh", "remote", "online"],
  };

  const keywords = [...(baseKeywordsByRule[ruleCode] || [])];

  Object.entries(evidence).forEach(([key, value]) => {
    if (key === "dateChecks" && Array.isArray(value)) {
      value.forEach((entry) => {
        if (entry && typeof entry === "object") {
          const rawDate = (entry as { raw?: unknown }).raw;
          keywords.push(...toStringArray(rawDate));
        }
      });
      return;
    }

    keywords.push(...toStringArray(value));
  });

  return [...new Set(keywords.map((item) => item.toLowerCase()))];
}

function selectEvidencePageIndexes(
  ruleCode: string,
  evidence: Record<string, unknown>,
  pageTexts: string[],
  maxPages = 2,
): number[] {
  if (!pageTexts.length) return [];

  const keywords = buildRuleKeywords(ruleCode, evidence).filter((item) => item.length >= 2);
  if (!keywords.length) {
    return [0];
  }

  const scored = pageTexts.map((pageText, index) => {
    const normalized = pageText.toLowerCase();
    const score = keywords.reduce((total, keyword) => {
      return normalized.includes(keyword) ? total + 1 : total;
    }, 0);
    return { index, score };
  });

  const matched = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPages)
    .map((item) => item.index);

  if (matched.length) return matched;
  return [0];
}

export default function Home() {
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [data, setData] = useState<ApiResponse | null>(null);
  const [evidencePreviewUrls, setEvidencePreviewUrls] = useState<string[]>([]);
  const [pdfPageTexts, setPdfPageTexts] = useState<string[]>([]);

  useEffect(() => {
    const savedApiKey = sessionStorage.getItem(SESSION_STORAGE_KEY) || "";
    if (savedApiKey) {
      setApiKey(savedApiKey);
      setApiKeyInput(savedApiKey);
    }
  }, []);

  const keyConfigured = Boolean(apiKey);

  const apiKeyPreview = useMemo(() => {
    if (!apiKey) return "";
    if (apiKey.length < 10) return "********";
    return `${apiKey.slice(0, 6)}...${apiKey.slice(-4)}`;
  }, [apiKey]);

  const saveApiKey = () => {
    const cleaned = apiKeyInput.trim();
    if (!cleaned) {
      setError("API key OpenAI wajib diisi.");
      return;
    }

    sessionStorage.setItem(SESSION_STORAGE_KEY, cleaned);
    setApiKey(cleaned);
    setError("");
  };

  const resetApiKey = () => {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    setApiKey("");
    setApiKeyInput("");
    setData(null);
    setPdfPageTexts([]);
    setEvidencePreviewUrls((previous) => {
      previous.forEach((url) => URL.revokeObjectURL(url));
      return [];
    });
  };

  useEffect(() => {
    return () => {
      evidencePreviewUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [evidencePreviewUrls]);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!apiKey) {
      setError("Simpan API key OpenAI dulu sebelum proses PDF.");
      return;
    }

    if (!file) {
      setError("Pilih file PDF dulu.");
      return;
    }

    try {
      setLoading(true);
      setError("");
      setData(null);

      const { imageFiles, pageTexts } = await convertPdfToImagesInBrowser(file);
      setPdfPageTexts(pageTexts);
      setEvidencePreviewUrls((previous) => {
        previous.forEach((url) => URL.revokeObjectURL(url));
        return imageFiles.map((imageFile) => URL.createObjectURL(imageFile));
      });

      const formData = new FormData();
      formData.append("apiKey", apiKey);
      imageFiles.forEach((imageFile) => {
        formData.append("receiptImages", imageFile);
      });

      const response = await fetch("/api/parse-pdf", {
        method: "POST",
        body: formData,
      });

      const body = (await response.json()) as ApiResponse & { error?: string };

      if (!response.ok) {
        throw new Error(body.error || "Gagal memproses PDF.");
      }

      setData(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Terjadi kesalahan.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 py-10">
      <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4">
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-2xl font-bold text-slate-900">PDF OCR LKM Validator</h1>
          <p className="mt-2 text-sm text-slate-600">
            PDF akan diubah jadi image di browser, lalu image diproses OCR OpenAI untuk
            menghasilkan JSON dan validasi LKM.
          </p>

          {!keyConfigured ? (
            <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <p className="text-sm font-medium text-amber-900">
                Sesi pertama: masukkan API key OpenAI dulu.
              </p>
              <div className="mt-3 flex flex-col gap-3 sm:flex-row">
                <input
                  type="password"
                  placeholder="sk-..."
                  className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-amber-500"
                  value={apiKeyInput}
                  onChange={(event) => setApiKeyInput(event.target.value)}
                />
                <button
                  type="button"
                  onClick={saveApiKey}
                  className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700"
                >
                  Simpan Key
                </button>
              </div>
              <p className="mt-2 text-xs text-amber-800">
                API key disimpan hanya di session browser ini.
              </p>
            </div>
          ) : (
            <div className="mt-5 flex flex-wrap items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <p className="text-sm text-emerald-900">
                API key aktif: <span className="font-semibold">{apiKeyPreview}</span>
              </p>
              <button
                type="button"
                onClick={resetApiKey}
                className="rounded-lg border border-emerald-700 px-3 py-1 text-sm text-emerald-800 hover:bg-emerald-100"
              >
                Ganti API Key
              </button>
            </div>
          )}
        </section>

        <form
          onSubmit={onSubmit}
          className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
        >
          <h2 className="text-lg font-semibold text-slate-900">Input PDF</h2>

          <div className="mt-4">
            <input
              type="file"
              accept="application/pdf"
              onChange={(event) => setFile(event.target.files?.[0] || null)}
              className="w-full rounded-lg border border-slate-300 p-2 text-sm"
            />
            <p className="mt-2 text-xs text-slate-500">
              Maksimal {MAX_RENDER_PAGES} halaman pertama akan dirender menjadi image.
            </p>
          </div>

          <button
            type="submit"
            disabled={loading || !keyConfigured}
            className="mt-5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Konversi PDF ke image + OCR..." : "Konversi ke JSON"}
          </button>

          {error ? <p className="mt-4 text-sm text-red-600">{error}</p> : null}
        </form>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900">Hasil Validasi LKM</h2>

          {!data?.validation ? (
            <p className="mt-3 text-sm text-slate-500">
              Belum ada hasil validasi. Jalankan proses OCR untuk menilai valid/tidak valid.
            </p>
          ) : (
            <>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    data.validation.status === "VALID"
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-red-100 text-red-700"
                  }`}
                >
                  {data.validation.status}
                </span>
                <span className="text-sm text-slate-700">
                  Skor: <span className="font-semibold">{data.validation.score}</span>/100
                </span>
              </div>

              <p className="mt-3 text-sm text-slate-600">{data.validation.summary}</p>

              <div className="mt-4 space-y-3">
                {data.validation.ruleResults.map((rule) => (
                  <div key={rule.ruleCode} className="rounded-xl border border-slate-200 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-slate-500">{rule.ruleCode}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          rule.passed
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-red-100 text-red-700"
                        }`}
                      >
                        {rule.passed ? "PASS" : "FAIL"}
                      </span>
                    </div>
                    <p className="mt-2 text-sm font-medium text-slate-900">{rule.title}</p>
                    <p className="mt-1 text-sm text-slate-600">{rule.reason}</p>
                    {!rule.passed && evidencePreviewUrls.length ? (
                      <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-2">
                        <p className="mb-2 text-xs font-medium text-slate-600">
                          Evidence image spesifik (berdasarkan rule + konten halaman)
                        </p>
                        <div className="grid gap-2 md:grid-cols-2">
                          {selectEvidencePageIndexes(
                            rule.ruleCode,
                            rule.evidence || {},
                            pdfPageTexts,
                            2,
                          )
                            .map((pageIndex) => ({
                              pageIndex,
                              url: evidencePreviewUrls[pageIndex],
                            }))
                            .filter((entry) => Boolean(entry.url))
                            .map((entry) => (
                              <div key={`${rule.ruleCode}-${entry.pageIndex}`}>
                                <p className="mb-1 text-[11px] text-slate-500">
                                  Halaman {entry.pageIndex + 1}
                                </p>
                                <Image
                                  src={entry.url as string}
                                  alt={`Evidence ${rule.ruleCode} halaman ${entry.pageIndex + 1}`}
                                  width={1200}
                                  height={800}
                                  unoptimized
                                  className="max-h-72 w-full rounded-md object-contain"
                                />
                              </div>
                            ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900">Hasil OCR (Teks)</h2>

          {!data ? (
            <p className="mt-3 text-sm text-slate-500">
              Belum ada hasil. Jalankan proses OCR untuk melihat teks OCR.
            </p>
          ) : (
            <pre className="mt-3 max-h-[500px] overflow-auto whitespace-pre-wrap rounded-xl bg-slate-950 p-4 text-xs text-slate-100">
              {data.ocrText || deriveOcrText(data.result) || "Teks OCR tidak tersedia pada output."}
            </pre>
          )}
        </section>
      </main>
    </div>
  );
}

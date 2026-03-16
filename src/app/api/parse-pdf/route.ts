import { NextResponse } from 'next/server'
import OpenAI from 'openai'
import { validateLkmResult } from '@/lib/lkm-validation'

const VISION_TIMEOUT_MS = 120_000
const TOTAL_REQUEST_TIMEOUT_MS = 180_000
const VISION_MODEL = 'gpt-5.1'
const MAX_RECEIPT_IMAGES = 12
const MAX_IMAGE_SIZE_BYTES = 8 * 1024 * 1024
const MAX_OCR_CONTEXT_CHARS = 120_000

class TimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TimeoutError'
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timeoutId: NodeJS.Timeout | null = null

  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new TimeoutError(message))
    }, timeoutMs)
  })

  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

async function getImageDataUrlsFromFormData(formData: FormData): Promise<{
  imageDataUrls: string[]
  pageCount: number
}> {
  const imageFiles = formData
    .getAll('receiptImages')
    .filter((entry): entry is File => entry instanceof File)

  if (!imageFiles.length) {
    throw new Error(
      'Belum ada image dari frontend. Upload PDF lalu tunggu konversi PDF ke image selesai.',
    )
  }

  if (imageFiles.length > MAX_RECEIPT_IMAGES) {
    throw new Error(
      `Jumlah image halaman terlalu banyak. Maksimal ${MAX_RECEIPT_IMAGES} halaman.`,
    )
  }

  const imageDataUrls: string[] = []

  for (const imageFile of imageFiles) {
    if (!imageFile.type.startsWith('image/')) {
      throw new Error('File receiptImages harus berupa image.')
    }

    if (imageFile.size > MAX_IMAGE_SIZE_BYTES) {
      throw new Error('Ukuran image terlalu besar. Maksimal 8MB per halaman.')
    }

    const arrayBuffer = await imageFile.arrayBuffer()
    const base64 = Buffer.from(arrayBuffer).toString('base64')
    imageDataUrls.push(`data:${imageFile.type};base64,${base64}`)
  }

  return {
    imageDataUrls,
    pageCount: imageDataUrls.length,
  }
}

function safeJsonParse(raw: string) {
  try {
    return JSON.parse(raw)
  } catch {
    const candidate = raw.match(/\{[\s\S]*\}$/)?.[0] ?? raw
    return JSON.parse(candidate)
  }
}

const SYSTEM_PROMPT_JSON =
  'You convert PDF content into structured JSON. Always return valid JSON only.'
const SYSTEM_PROMPT_OCR =
  'You are an OCR engine. Return plain text only, preserving line breaks as much as possible.'
const OCR_TEXT_INSTRUCTION = `Ekstrak seluruh teks yang terbaca dari semua image halaman.
- Output HARUS plain text, bukan JSON/markdown.
- Pertahankan urutan baca alami dokumen dari atas ke bawah per halaman.
- Sertakan penanda halaman: [PAGE n] untuk setiap awal halaman.`

const JSON_INSTRUCTION = `Ubah dokumen PDF berikut menjadi JSON dengan struktur:
{
  "title": string | null,
  "retrievedData": {
    "tanggalKunjungan": string | null,
    "dataMerchant": {
      "merchantName": string | null,
      "MID": string | null,
      "TID": string | null,
      "Alamat": string | null
    },
    "keteranganKunjungan": string | null,
    "receiptPurchase": [{
      "merchant_name": string | null,
      "branch_office": string | null,
      "merchant_address_lines": string[],
      "card_type": string | null,
      "card_number": string | null,
      "sale": {
        "date": string | null,
        "time": string | null,
        "batch": string | null,
        "trace_number": string | null,
        "ref_number": string | null,
        "appr": string | null
      },
      "amount_transaction": number | null
    }],
    "strukRefundQr": [{
      "merchant": string | null,
      "tid": string | null,
      "date": string | null,
      "time": string | null,
      "currency": string | null,
      "subtotal": number | null,
      "tax": number | null,
      "serviceCharge": number | null,
      "discount": number | null,
      "total": number | null,
      "paymentMethod": string | null,
      "items": [{
        "name": string,
        "quantity": number | null,
        "unitPrice": number | null,
        "lineTotal": number | null
      }],
      "rawOcrText": string | null
    }],
    "strukVoidBrizzi": [{
      "merchant": string | null,
      "tid": string | null,
      "date": string | null,
      "time": string | null,
      "currency": string | null,
      "subtotal": number | null,
      "tax": number | null,
      "serviceCharge": number | null,
      "discount": number | null,
      "total": number | null,
      "paymentMethod": string | null,
      "items": [{
        "name": string,
        "quantity": number | null,
        "unitPrice": number | null,
        "lineTotal": number | null
      }],
      "rawOcrText": string | null
    }]
  },
  "rawTextSample": string
}

Aturan:
- Baca keseluruhan dokumen termasuk teks di gambar (OCR), terutama gambar struk di dalam PDF.
- Ambil nilai "Terminal ID" (atau label setara seperti TID di struk) untuk setiap struk jika ada.
- Untuk receiptPurchase, baca urutan bagian struk dari atas ke bawah setelah logo BRI:
  nama merchant, kantor cabang, 2 baris alamat lengkap, card type, nomor kartu (jika debit),
  section sale (date, time, batch, trace number, ref number, appr), amount transaction.
- "merchant_address_lines" harus berupa array maksimal 2 baris yang terbaca.
- "card_number" wajib ada untuk setiap receiptPurchase; isi null jika bukan debit atau tidak ada.
- "sale.date" dan "sale.time" disimpan sesuai teks asli struk.
- "amount_transaction" harus number murni (tanpa simbol currency/pemisah ribuan).
- Wajib retrieve field berikut ke "retrievedData":
  1) tanggalKunjungan
  2) dataMerchant
  3) keteranganKunjungan
  4) receiptPurchase
  5) strukRefundQr
  6) strukVoidBrizzi
- Klasifikasikan struk ke kategori purchase/refund QR/void brizzi berdasarkan isi struk/LKM.
- Ambil pasangan label dan nilai dari LKM (termasuk yang terbaca dari gambar struk) ke "lkmLabelPairs".
- "receiptIndex" diisi indeks struk di "receipts" jika label terkait struk tertentu, jika tidak isi null.
- Jika data tidak ada, isi dengan null atau array kosong.
- Jangan tambahkan markdown.`

type JsonObject = Record<string, unknown>

type LabelPair = {
  label: string
  value: unknown
  receiptIndex: number | null
}

function toSnakeCaseLabel(input: string): string {
  const normalized = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_')

  if (!normalized) return ''
  return /^[0-9]/.test(normalized) ? `field_${normalized}` : normalized
}

function toStringValues(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .flatMap((entry) => toStringValues(entry))
      .map((entry) => entry.trim())
      .filter(Boolean)
  }

  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? [trimmed] : []
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return [String(value)]
  }

  if (value && typeof value === 'object') {
    return [JSON.stringify(value)]
  }

  return []
}

function parseLabelPairs(input: unknown): LabelPair[] {
  if (!Array.isArray(input)) return []

  return input
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null

      const item = entry as {
        label?: unknown
        value?: unknown
        receiptIndex?: unknown
      }

      const label = typeof item.label === 'string' ? item.label.trim() : ''
      if (!label) return null

      const receiptIndex =
        Number.isInteger(item.receiptIndex) && Number(item.receiptIndex) >= 0
          ? Number(item.receiptIndex)
          : null

      return {
        label,
        value: item.value,
        receiptIndex,
      } as LabelPair
    })
    .filter((entry): entry is LabelPair => entry !== null)
}

function appendValues(
  target: Record<string, string[]>,
  key: string,
  values: string[],
): void {
  if (!target[key]) {
    target[key] = []
  }
  target[key].push(...values)
}

function enrichParsedWithLkmFields(parsed: JsonObject): JsonObject {
  const labelPairs = parseLabelPairs(parsed.lkmLabelPairs)
  const lkmFields: Record<string, string[]> = {}
  const perReceiptFields = new Map<number, Record<string, string[]>>()

  for (const pair of labelPairs) {
    const key = toSnakeCaseLabel(pair.label)
    if (!key) continue

    const values = toStringValues(pair.value)
    if (!values.length) continue

    appendValues(lkmFields, key, values)

    if (pair.receiptIndex !== null) {
      const receiptFieldMap = perReceiptFields.get(pair.receiptIndex) ?? {}
      appendValues(receiptFieldMap, key, values)
      perReceiptFields.set(pair.receiptIndex, receiptFieldMap)
    }
  }

  const receipts = Array.isArray(parsed.receipts) ? parsed.receipts : []
  const enrichedReceipts = receipts.map((receipt, index) => {
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
      return receipt
    }

    return {
      ...(receipt as JsonObject),
      labelFields: perReceiptFields.get(index) ?? {},
    }
  })

  return {
    ...parsed,
    receipts: enrichedReceipts,
    lkmFields,
  }
}

function ensureRetrievedDataShape(parsed: JsonObject): JsonObject {
  const rawRetrieved =
    parsed.retrievedData && typeof parsed.retrievedData === 'object'
      ? (parsed.retrievedData as JsonObject)
      : {}

  const asNullableString = (value: unknown): string | null => {
    if (typeof value !== 'string') return null
    const trimmed = value.trim()
    return trimmed ? trimmed : null
  }

  const asNullableNumber = (value: unknown): number | null => {
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : null
    }

    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (!trimmed) return null

      const normalized = trimmed.replace(/[^0-9,.-]/g, '')
      const lastComma = normalized.lastIndexOf(',')
      const lastDot = normalized.lastIndexOf('.')

      let candidate = normalized
      if (lastComma >= 0 && lastDot >= 0) {
        if (lastComma > lastDot) {
          candidate = normalized.replace(/\./g, '').replace(',', '.')
        } else {
          candidate = normalized.replace(/,/g, '')
        }
      } else if (lastComma >= 0) {
        const decimalDigits = normalized.length - lastComma - 1
        candidate =
          decimalDigits > 0 && decimalDigits <= 2
            ? normalized.replace(',', '.')
            : normalized.replace(/,/g, '')
      }

      const parsedNumber = Number(candidate)
      return Number.isFinite(parsedNumber) ? parsedNumber : null
    }

    return null
  }

  const asAddressLines = (value: unknown): string[] => {
    if (Array.isArray(value)) {
      return value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, 2)
    }

    const singleLine = asNullableString(value)
    if (!singleLine) return []

    return singleLine
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .slice(0, 2)
  }

  const normalizeReceiptPurchaseItem = (value: unknown): JsonObject => {
    if (typeof value === 'string') {
      return {
        merchant_name: null,
        branch_office: null,
        merchant_address_lines: [],
        card_type: null,
        card_number: null,
        sale: {
          date: null,
          time: null,
          batch: null,
          trace_number: null,
          ref_number: null,
          appr: null,
        },
        amount_transaction: null,
        rawOcrText: value.trim() || null,
      }
    }

    const item =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as JsonObject)
        : {}
    const rawSale =
      item.sale && typeof item.sale === 'object' && !Array.isArray(item.sale)
        ? (item.sale as JsonObject)
        : {}

    return {
      merchant_name: asNullableString(item.merchant_name),
      branch_office: asNullableString(item.branch_office),
      merchant_address_lines: asAddressLines(item.merchant_address_lines),
      card_type: asNullableString(item.card_type),
      card_number: asNullableString(item.card_number),
      sale: {
        date: asNullableString(rawSale.date),
        time: asNullableString(rawSale.time),
        batch: asNullableString(rawSale.batch),
        trace_number: asNullableString(rawSale.trace_number),
        ref_number: asNullableString(rawSale.ref_number),
        appr: asNullableString(rawSale.appr),
      },
      amount_transaction: asNullableNumber(item.amount_transaction),
      rawOcrText: asNullableString(item.rawOcrText),
    }
  }

  const normalizeReceiptPurchase = (value: unknown): JsonObject[] => {
    if (!Array.isArray(value)) return []
    return value.map((entry) => normalizeReceiptPurchaseItem(entry))
  }

  const normalizeDataMerchant = (value: unknown): JsonObject => {
    const item =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as JsonObject)
        : {}

    return {
      merchantName: asNullableString(item.merchantName),
      MID: asNullableString(item.MID),
      TID: asNullableString(item.TID),
      Alamat: asNullableString(item.Alamat),
    }
  }

  const normalizeGenericReceipt = (value: unknown): JsonObject => {
    if (typeof value === 'string') {
      return {
        date: null,
        tid: null,
        terminal_id: null,
        rawOcrText: value.trim() || null,
      }
    }

    const item =
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as JsonObject)
        : {}

    return {
      ...item,
      date: asNullableString(item.date),
      tid: asNullableString(item.tid),
      terminal_id: asNullableString(item.terminal_id),
      rawOcrText: asNullableString(item.rawOcrText),
    }
  }

  const normalizeGenericReceiptArray = (value: unknown): JsonObject[] => {
    if (!Array.isArray(value)) return []
    return value.map((entry) => normalizeGenericReceipt(entry))
  }

  return {
    ...parsed,
    retrievedData: {
      tanggalKunjungan: asNullableString(rawRetrieved.tanggalKunjungan),
      dataMerchant: normalizeDataMerchant(rawRetrieved.dataMerchant),
      keteranganKunjungan: asNullableString(rawRetrieved.keteranganKunjungan),
      receiptPurchase: normalizeReceiptPurchase(rawRetrieved.receiptPurchase),
      strukRefundQr: normalizeGenericReceiptArray(rawRetrieved.strukRefundQr),
      strukVoidBrizzi: normalizeGenericReceiptArray(
        rawRetrieved.strukVoidBrizzi,
      ),
    },
  }
}

function extractOutputText(response: unknown): string {
  const typed = response as {
    output_text?: string
    output?: Array<{
      content?: Array<{
        type?: string
        text?: string
      }>
    }>
  }

  if (typeof typed.output_text === 'string' && typed.output_text.trim()) {
    return typed.output_text
  }

  const chunks =
    typed.output
      ?.flatMap((item) => item.content || [])
      .filter(
        (part) => part.type === 'output_text' && typeof part.text === 'string',
      )
      .map((part) => part.text || '') || []

  return chunks.join('\n').trim()
}

async function parseImagesWithVision(
  client: OpenAI,
  imageDataUrls: string[],
  fullOcrText: string,
): Promise<Record<string, unknown>> {
  const imageParts = imageDataUrls.map((imageUrl) => ({
    type: 'input_image' as const,
    image_url: imageUrl,
    detail: 'auto' as const,
  }))

  const ocrContext = fullOcrText.slice(0, MAX_OCR_CONTEXT_CHARS)

  const response = await client.responses.create(
    {
      model: VISION_MODEL,
      input: [
        {
          role: 'system',
          content: [{ type: 'input_text', text: SYSTEM_PROMPT_JSON }],
        },
        {
          role: 'user',
          content: [
            { type: 'input_text', text: JSON_INSTRUCTION },
            {
              type: 'input_text',
              text: `Konteks OCR full text (gunakan sebagai referensi utama):\n${ocrContext}`,
            },
            ...imageParts,
          ],
        },
      ],
    },
    { timeout: VISION_TIMEOUT_MS },
  )

  const rawOutput = extractOutputText(response)
  if (!rawOutput) {
    throw new Error('OpenAI tidak mengembalikan output.')
  }

  const parsed = safeJsonParse(rawOutput) as JsonObject
  return ensureRetrievedDataShape(enrichParsedWithLkmFields(parsed))
}

async function extractFullOcrText(
  client: OpenAI,
  imageDataUrls: string[],
): Promise<string> {
  const imageParts = imageDataUrls.map((imageUrl) => ({
    type: 'input_image' as const,
    image_url: imageUrl,
    detail: 'auto' as const,
  }))

  const response = await client.responses.create(
    {
      model: VISION_MODEL,
      input: [
        {
          role: 'system',
          content: [{ type: 'input_text', text: SYSTEM_PROMPT_OCR }],
        },
        {
          role: 'user',
          content: [
            { type: 'input_text', text: OCR_TEXT_INSTRUCTION },
            ...imageParts,
          ],
        },
      ],
    },
    { timeout: VISION_TIMEOUT_MS },
  )

  const rawText = extractOutputText(response)
  if (!rawText) {
    throw new Error('OpenAI tidak mengembalikan teks OCR.')
  }

  return rawText
}

export async function POST(request: Request) {
  try {
    const formData = await withTimeout(
      request.formData(),
      TOTAL_REQUEST_TIMEOUT_MS,
      'Request timeout saat membaca form data.',
    )

    const apiKey = String(formData.get('apiKey') || '').trim()
    if (!apiKey) {
      return NextResponse.json(
        { error: 'API key OpenAI wajib diisi.' },
        { status: 400 },
      )
    }

    const { imageDataUrls, pageCount } = await withTimeout(
      getImageDataUrlsFromFormData(formData),
      TOTAL_REQUEST_TIMEOUT_MS,
      'Timeout saat membaca image dari frontend.',
    )

    const client = new OpenAI({ apiKey })
    const ocrText = await withTimeout(
      extractFullOcrText(client, imageDataUrls),
      VISION_TIMEOUT_MS + 15_000,
      'Timeout saat ekstraksi OCR full text.',
    )
    const parsed = await withTimeout(
      parseImagesWithVision(client, imageDataUrls, ocrText),
      VISION_TIMEOUT_MS + 15_000,
      'Timeout saat memproses OCR/OpenAI. Coba ulang dalam beberapa saat.',
    )
    const validation = validateLkmResult(parsed)

    return NextResponse.json({
      source: 'upload',
      parseMode: 'frontend_pdf_to_image_vision',
      pageCount,
      textLength: ocrText.length,
      ocrText,
      result: parsed,
      validation,
    })
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Terjadi kesalahan tak terduga.'

    const status = error instanceof TimeoutError ? 504 : 500
    return NextResponse.json({ error: message }, { status })
  }
}

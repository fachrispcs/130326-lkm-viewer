import { createSign } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { validateLkmResult } from '@/lib/lkm-validation'
import { getSessionFromRequest } from '@/lib/auth-session'

const VISION_TIMEOUT_MS = 120_000
const TOTAL_REQUEST_TIMEOUT_MS = 180_000
const MAX_RECEIPT_IMAGES = 12
const MAX_IMAGE_SIZE_BYTES = 8 * 1024 * 1024
const MAX_OCR_CONTEXT_CHARS = 120_000
const GOOGLE_TOKEN_SCOPE = 'https://www.googleapis.com/auth/cloud-platform'
const GOOGLE_OCR_ENDPOINT = 'https://vision.googleapis.com/v1/images:annotate'

type JsonObject = Record<string, unknown>

type LabelPair = {
  label: string
  value: unknown
  receiptIndex: number | null
}

type GoogleServiceAccount = {
  project_id: string
  private_key: string
  client_email: string
  token_uri: string
}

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
  imageBase64List: string[]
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
  const imageBase64List: string[] = []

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
    imageBase64List.push(base64)
  }

  return {
    imageDataUrls,
    imageBase64List,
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
      "amount_transaction": number | null,
      "rawOcrText": string | null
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
  "rawTextSample": string,
  "lkmLabelPairs": [{
    "label": string,
    "value": string,
    "receiptIndex": number | null
  }]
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

function cleanupMerchantName(value: string): string | null {
  const cleaned = value.replace(/\s+/g, ' ').trim()
  if (!cleaned) return null

  const lowered = cleaned.toLowerCase()
  const genericKeywords = [
    'nama merchant',
    'data merchant',
    'laporan kunjungan merchant',
    'implementasi',
    'status',
    'pembayaran',
    'sale',
    'void',
    'refund',
    'qris',
  ]

  if (genericKeywords.some((keyword) => lowered.includes(keyword))) {
    return null
  }

  if (lowered === 'mid' || lowered === 'tid' || lowered === 'alamat') {
    return null
  }

  return cleaned
}

function extractMerchantFromDataMerchantTable(rawText: string): string | null {
  const namaMerchantLabelPattern = /na\w{1,4}\s+merchant/i
  const dataMerchantLabelPattern = /da\w{1,4}\s+merchant/i

  const fullTextMatch = rawText.match(
    /da\w{1,4}\s+merchant[\s\S]{0,2400}?na\w{1,4}\s+merchant\s*[:\-]?\s*([\s\S]{1,240}?)(?=\b(?:mid|tid|alamat|new\s+edc|old\s+edc|jenis\s+edc|merk\/type\s+edc|data\s+petugas|pengecekan\/aktivitas\/informasi)\b|$)/i,
  )
  if (fullTextMatch?.[1]) {
    const candidate = cleanupMerchantName(fullTextMatch[1])
    if (candidate) return candidate
  }

  const normalized = rawText.replace(/\s+/g, ' ').trim()
  if (normalized) {
    const compactMatch = normalized.match(
      /da\w{1,4}\s+merchant.{0,1200}?na\w{1,4}\s+merchant\s*[:\-]?\s*(.{1,120}?)(?=\s+(?:mid|tid|alamat|new\s+edc|old\s+edc|jenis\s+edc|merk\/type\s+edc|data\s+petugas|pengecekan\/aktivitas\/informasi)\b|$)/i,
    )
    if (compactMatch?.[1]) {
      const candidate = cleanupMerchantName(compactMatch[1])
      if (candidate) return candidate
    }
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  if (!lines.length) return null

  const dataMerchantIndex = lines.findIndex((line) => dataMerchantLabelPattern.test(line))
  if (dataMerchantIndex < 0) return null

  const boundaryIndex = lines.findIndex((line, index) => {
    if (index <= dataMerchantIndex) return false
    return (
      /^data\s+petugas/i.test(line) ||
      /^pengecekan\/aktivitas\/informasi/i.test(line) ||
      /^keterangan\s+kunjungan/i.test(line)
    )
  })

  const searchEnd = boundaryIndex >= 0 ? boundaryIndex : lines.length
  const block = lines.slice(dataMerchantIndex, searchEnd)

  for (let i = 0; i < block.length; i += 1) {
    const line = block[i]
    const dataMerchantInlineMatch = line.match(/^da\w{1,4}\s+merchant\b\s*[:\-]?\s*(.+)$/i)
    if (dataMerchantInlineMatch?.[1]) {
      const candidate = cleanupMerchantName(dataMerchantInlineMatch[1])
      if (candidate) return candidate
    }

    if (dataMerchantLabelPattern.test(line)) {
      for (let j = i + 1; j < block.length; j += 1) {
        const nextLine = block[j]
        if (
          /^(?:mid|tid|alamat|new\s+edc|old\s+edc|jenis\s+edc|merk\/type\s+edc|longitude|latitude)\b/i.test(
            nextLine,
          )
        ) {
          break
        }
        const candidate = cleanupMerchantName(nextLine)
        if (candidate) return candidate
      }
    }

    const inlineMatch = line.match(/^na\w{1,4}\s+merchant\b\s*[:\-]?\s*(.+)$/i)
    if (inlineMatch?.[1]) {
      const candidate = cleanupMerchantName(inlineMatch[1])
      if (candidate) return candidate
    }

    if (namaMerchantLabelPattern.test(line)) {
      for (let j = i + 1; j < block.length; j += 1) {
        const nextLine = block[j]
        if (/^(?:mid|tid|alamat|new\s+edc|old\s+edc|jenis\s+edc|merk\/type\s+edc)\b/i.test(nextLine)) {
          break
        }
        const candidate = cleanupMerchantName(nextLine)
        if (candidate) return candidate
      }
    }
  }

  return null
}

function ensureMerchantNameFromOcr(parsed: JsonObject, ocrText: string): JsonObject {
  const merchantFromOcr = extractMerchantFromDataMerchantTable(ocrText)
  if (!merchantFromOcr) return parsed

  const retrievedData =
    parsed.retrievedData && typeof parsed.retrievedData === 'object'
      ? (parsed.retrievedData as JsonObject)
      : {}
  const dataMerchant =
    retrievedData.dataMerchant && typeof retrievedData.dataMerchant === 'object'
      ? (retrievedData.dataMerchant as JsonObject)
      : {}
  const currentMerchantRaw = dataMerchant.merchantName
  const currentMerchant =
    typeof currentMerchantRaw === 'string' ? cleanupMerchantName(currentMerchantRaw) : null

  if (currentMerchant) {
    return parsed
  }

  return {
    ...parsed,
    retrievedData: {
      ...retrievedData,
      dataMerchant: {
        ...dataMerchant,
        merchantName: merchantFromOcr,
      },
    },
  }
}

function decodeDataUrl(dataUrl: string): string {
  const base64 = dataUrl.split(',')[1]
  if (!base64) {
    throw new Error('Format image data URL tidak valid.')
  }

  return Buffer.from(base64, 'base64').toString('utf8')
}

function parseLabelValueLines(rawText: string) {
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  const labelPairs: Array<{ label: string; value: string; receiptIndex: number | null }> = []

  for (const line of lines) {
    const colonPair = line.match(/^([A-Za-z][A-Za-z0-9\s()\/.-]{2,40}):\s*(.+)$/)
    if (colonPair) {
      labelPairs.push({
        label: colonPair[1].trim(),
        value: colonPair[2].trim(),
        receiptIndex: null,
      })
    }
  }

  return labelPairs
}

function normalizeTidValue(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .trim()

  if (!normalized) return null
  if (!/[0-9]/.test(normalized)) return null
  if (normalized.length < 6 || normalized.length > 20) return null
  return normalized
}

function extractFirstTidFromText(rawText: string): string | null {
  const regex = /(?:terminal\s*id|\btid\b)\s*[:#-]?\s*([A-Z0-9-]{4,})/gi
  let match: RegExpExecArray | null = regex.exec(rawText)

  while (match) {
    const tid = normalizeTidValue(match[1] ?? null)
    if (tid) return tid
    match = regex.exec(rawText)
  }

  return null
}

function getOcrPageTexts(ocrText: string): string[] {
  const byPageMarker = ocrText
    .split(/(?=\[PAGE\s+\d+\])/i)
    .map((chunk) =>
      chunk
        .replace(/^\[PAGE\s+\d+\]\s*/i, '')
        .trim(),
    )
    .filter(Boolean)

  if (byPageMarker.length > 0) return byPageMarker
  const fallback = ocrText.trim()
  return fallback ? [fallback] : []
}

function extractHeaderTidFromOcrText(ocrText: string): string | null {
  const firstPageText = getOcrPageTexts(ocrText)[0]
  if (!firstPageText) return null

  const lines = firstPageText
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

  const dataMerchantLabelPattern = /da\w{1,4}\s+merchant/i
  const boundaryPattern =
    /^(?:data\s+petugas|pengecekan\/aktivitas\/informasi|keterangan\s+kunjungan)\b/i

  const dataMerchantIndex = lines.findIndex((line) => dataMerchantLabelPattern.test(line))
  if (dataMerchantIndex < 0) return null

  const boundaryIndex = lines.findIndex((line, index) => {
    if (index <= dataMerchantIndex) return false
    return boundaryPattern.test(line)
  })

  const searchEnd = boundaryIndex >= 0 ? boundaryIndex : lines.length
  const dataMerchantLines = lines.slice(dataMerchantIndex, searchEnd)
  const dataMerchantBlock = dataMerchantLines.join('\n')
  const fromDataMerchantBlock = extractFirstTidFromText(dataMerchantBlock)
  if (fromDataMerchantBlock) {
    return fromDataMerchantBlock
  }

  const beforeDataMerchant = lines
    .slice(Math.max(0, dataMerchantIndex - 10), dataMerchantIndex)
    .join('\n')
    .toLowerCase()
  const hasStructuredDataMerchantLabels =
    /\bnama\s+merchant\b/.test(beforeDataMerchant) &&
    /\bmid\b/.test(beforeDataMerchant) &&
    /\btid\b/.test(beforeDataMerchant) &&
    /\balamat\b/.test(beforeDataMerchant)

  if (hasStructuredDataMerchantLabels) {
    const valueCandidates = dataMerchantLines
      .slice(1, 16)
      .filter(
        (line) =>
          !/^(?:longitude|latitude|old\s+edc|jenis\s+edc|merk\/type\s+edc|data\s+petugas|pengecekan\/aktivitas\/informasi|keterangan\s+kunjungan)\b/i.test(
            line,
          ),
      )

    const fromThirdValue = normalizeTidValue(valueCandidates[2] ?? null)
    if (fromThirdValue) return fromThirdValue
  }

  const numericCandidates = dataMerchantLines
    .slice(1, 24)
    .map((line) => line.replace(/\s+/g, ''))
    .filter((line) => /^\d{6,20}$/.test(line))

  if (numericCandidates.length >= 2) {
    const fromSecondNumeric = normalizeTidValue(numericCandidates[1] ?? null)
    if (fromSecondNumeric) return fromSecondNumeric
  }

  return null
}

function parseCurrencyLikeNumber(raw: string): number | null {
  const cleaned = raw.replace(/[^0-9,.-]/g, '').trim()
  if (!cleaned) return null

  const lastComma = cleaned.lastIndexOf(',')
  const lastDot = cleaned.lastIndexOf('.')
  let candidate = cleaned

  if (lastComma >= 0 && lastDot >= 0) {
    candidate =
      lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '')
  } else if (lastComma >= 0) {
    const decimalDigits = cleaned.length - lastComma - 1
    candidate =
      decimalDigits > 0 && decimalDigits <= 2
        ? cleaned.replace(',', '.')
        : cleaned.replace(/,/g, '')
  }

  const parsed = Number(candidate)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeCommonOcrLookalikes(text: string): string {
  return text
    .replace(/[Аа]/g, 'A')
    .replace(/[Рр]/g, 'P')
    .replace(/[Вв]/g, 'B')
    .replace(/[Іі]/g, 'I')
    .replace(/[Оо]/g, 'O')
    .replace(/[Ѕѕ]/g, 'S')
    .replace(/[Бб]/g, '6')
}

function parseRp6LikeToken(token: string): number | null {
  const normalized = token.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!normalized) return null

  if (/^(?:RP|AP)?0*6$/.test(normalized)) return 6
  if (/^(?:ARB|APB)$/.test(normalized)) return 6

  return null
}

function extractAmountTransactionFromText(rawText: string): number | null {
  const normalized = rawText.replace(/\r/g, '\n')
  const normalizedLookalike = normalizeCommonOcrLookalikes(normalized)
  const variants = [...new Set([normalized, normalizedLookalike])]

  const labelledPatterns = [
    /(?:amount\s*transaction|jumlah\s*transaksi|nominal)\s*[:=]?\s*(?:rp|idr)?\s*([0-9][0-9.,]*)/i,
    /(?:amount|total)\s*[:=]?\s*(?:rp|idr)\s*([0-9][0-9.,]*)/i,
  ]

  for (const variant of variants) {
    for (const pattern of labelledPatterns) {
      const match = variant.match(pattern)
      if (match?.[1]) {
        const amount = parseCurrencyLikeNumber(match[1])
        if (amount !== null) return amount
      }
    }
  }

  for (const variant of variants) {
    const amountTokenMatch = variant.match(
      /(?:amount\s*transaction|amount)\s*[:=]?\s*([A-Z0-9]{1,8})\b/i,
    )
    if (amountTokenMatch?.[1]) {
      const rp6Like = parseRp6LikeToken(amountTokenMatch[1])
      if (rp6Like !== null) return rp6Like
    }
  }

  const hasReceiptContext =
    /\b(terminal\s*id|merchant\s*id|trace|appr|batch|ref(?:f)?\s*no|card\s*type|void\s+sale|struk)\b/i.test(
      normalized,
    )
  if (!hasReceiptContext) return null

  for (const variant of variants) {
    const rpMatches = [...variant.matchAll(/\b(?:rp|idr)\s*([0-9][0-9.,]*)/gi)]
    for (const match of rpMatches) {
      const amount = parseCurrencyLikeNumber(match[1] ?? '')
      if (amount !== null) return amount
    }
  }

  return null
}

function isLikelyLkmFormPage(rawText: string): boolean {
  const lower = rawText.toLowerCase()
  const hasLkmSignals =
    /\blaporan\s+kunjungan\s+merchant\b/.test(lower) ||
    /\bpengecekan\/aktivitas\/informasi\b/.test(lower) ||
    /\bdata\s+merchant\b/.test(lower) ||
    /\bketerangan\s+kunjungan\b/.test(lower)

  if (!hasLkmSignals) return false

  const hasReceiptSignals =
    /\b(terminal\s*id|merchant\s*id|trace|appr|batch|ref(?:f)?\s*no|card\s*type|void\s+sale|struk)\b/.test(
      lower,
    )

  return !hasReceiptSignals
}

function isLikelyQrisReceiptText(rawText: string): boolean {
  const lower = rawText.toLowerCase()
  if (/(?:info|fo|ufo)\s+saldo\s+brizz[a-z0-9]*/.test(lower)) return false

  return (
    /\bqris\s*pay\b/.test(lower) ||
    /\bqr(?:\s|-)?pay\b/.test(lower) ||
    /\bpayment\s+qris\b/.test(lower) ||
    /\bstruk\s+refund\s+qr(?:is)?\b/.test(lower) ||
    /\brefund\s+qr(?:is)?\b/.test(lower)
  )
}

function isLikelyBrizziReceiptText(rawText: string): boolean {
  const lower = rawText.toLowerCase()
  return (
    /\bstruk\s+void\s+brizzi\b/.test(lower) ||
    /\binfo\s+saldo\s+brizzi\b/.test(lower) ||
    /\bvoid\s+brizzi\b/.test(lower) ||
    /\b(?:info|fo|ufo)\s+saldo\s+brizz[a-z0-9]*\b/.test(lower) ||
    /\bsaldo\s+brizz[a-z0-9]*\b/.test(lower)
  )
}

function isLikelyCardPurchaseReceiptText(rawText: string): boolean {
  const lower = rawText.toLowerCase()

  const hasLkmSignals =
    /\blaporan\s+kunjungan\s+merchant\b/.test(lower) ||
    /\bpengecekan\/aktivitas\/informasi\b/.test(lower) ||
    /\bdata\s+merchant\b/.test(lower) ||
    /\bketerangan\s+kunjungan\b/.test(lower)

  const hasStrongReceiptSignals =
    /\b(terminal\s*id|merchant\s*id|trace|appr|batch|ref(?:f)?\s*no|card\s*type|amount|void\s+sale)\b/.test(
      lower,
    )

  const hasSaleSignal = /\bsale\b/.test(lower)

  if (hasLkmSignals && !hasStrongReceiptSignals) {
    return false
  }

  return hasStrongReceiptSignals && hasSaleSignal
}

function extractTransactionDateFromText(rawText: string): string | null {
  const text = rawText.replace(/\r/g, '\n')
  const nowYear = new Date().getFullYear()
  const monthMap: Record<string, number> = {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    april: 4,
    may: 5,
    mei: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    agu: 8,
    august: 8,
    sep: 9,
    september: 9,
    oct: 10,
    october: 10,
    okt: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12,
    des: 12,
    januari: 1,
    februari: 2,
    maret: 3,
    juni: 6,
    juli: 7,
    agustus: 8,
    oktober: 10,
    desember: 12,
  }

  const toYear = (value: number): number => (value < 100 ? 2000 + value : value)
  const isPlausibleYear = (year: number): boolean => year >= 2000 && year <= nowYear + 1

  type Candidate = { day: number; month: number; year: number | null }

  const candidates: Candidate[] = []

  for (const match of text.matchAll(/\b(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})\b/g)) {
    candidates.push({
      year: toYear(Number(match[1])),
      month: Number(match[2]),
      day: Number(match[3]),
    })
  }

  for (const match of text.matchAll(/\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})\b/g)) {
    candidates.push({
      day: Number(match[1]),
      month: Number(match[2]),
      year: toYear(Number(match[3])),
    })
  }

  for (const match of text.matchAll(
    /\b(\d{1,2})\s+(jan|january|feb|february|mar|march|apr|april|mei|may|jun|june|jul|july|aug|agu|august|sep|september|oct|october|okt|nov|november|dec|december|des|januari|februari|maret|juni|juli|agustus|oktober|desember)\s+(\d{2,4})\b/gi,
  )) {
    candidates.push({
      day: Number(match[1]),
      month: monthMap[String(match[2]).toLowerCase()],
      year: toYear(Number(match[3])),
    })
  }

  for (const match of text.matchAll(/\b(\d{1,2})[\/-](\d{1,2})\s+\d{1,2}:\d{2}(?::\d{2})?\b/g)) {
    candidates.push({
      day: Number(match[1]),
      month: Number(match[2]),
      year: null,
    })
  }

  const validDayMonth = (day: number, month: number): boolean =>
    Number.isInteger(day) &&
    Number.isInteger(month) &&
    day >= 1 &&
    day <= 31 &&
    month >= 1 &&
    month <= 12

  const explicitYears = candidates
    .filter((item) => item.year !== null && validDayMonth(item.day, item.month))
    .map((item) => item.year as number)
    .filter((year) => isPlausibleYear(year))

  let dominantYear: number | null = null
  if (explicitYears.length) {
    const counts = new Map<number, number>()
    explicitYears.forEach((year) => {
      counts.set(year, (counts.get(year) ?? 0) + 1)
    })
    dominantYear = [...counts.entries()].sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1]
      return Math.abs(a[0] - nowYear) - Math.abs(b[0] - nowYear)
    })[0][0]
  }

  const resolved = candidates
    .map((item) => ({
      day: item.day,
      month: item.month,
      year: item.year ?? dominantYear,
    }))
    .filter(
      (item): item is { day: number; month: number; year: number } =>
        item.year !== null &&
        validDayMonth(item.day, item.month) &&
        isPlausibleYear(item.year),
    )

  if (!resolved.length) return null

  const keyOf = (item: { day: number; month: number; year: number }) =>
    `${item.day}-${item.month}-${item.year}`
  const counts = new Map<string, number>()
  resolved.forEach((item) => {
    const key = keyOf(item)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  })

  const selected = [...resolved].sort((a, b) => {
    const countA = counts.get(keyOf(a)) ?? 0
    const countB = counts.get(keyOf(b)) ?? 0
    if (countB !== countA) return countB - countA
    return Math.abs(a.year - nowYear) - Math.abs(b.year - nowYear)
  })[0]

  return `${String(selected.day).padStart(2, '0')}/${String(selected.month).padStart(2, '0')}/${selected.year}`
}

function parseOcrTextToJson(ocrText: string): JsonObject {
  const lines = ocrText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  const firstContentLine = lines.find((line) => !line.startsWith('[PAGE')) || null
  const headerTid = extractHeaderTidFromOcrText(ocrText)
  const visitDate = extractTransactionDateFromText(ocrText)

  const pages = ocrText
    .split(/(?=\[PAGE\s+\d+\])/i)
    .map((chunk) => chunk.trim())
    .filter(Boolean)

  const receiptPurchase: JsonObject[] = []
  const strukRefundQr: JsonObject[] = []
  const strukVoidBrizzi: JsonObject[] = []

  pages.forEach((pageText) => {
    const pageTid = extractFirstTidFromText(pageText) ?? headerTid
    const pageAmountTransaction = extractAmountTransactionFromText(pageText)
    const pageDate = extractTransactionDateFromText(pageText)
    const isCardPurchasePage = isLikelyCardPurchaseReceiptText(pageText)
    const entry = {
      merchant: null,
      tid: pageTid ?? null,
      date: pageDate ?? null,
      time: null,
      rawOcrText: pageText,
    }

    if (isLikelyQrisReceiptText(pageText)) {
      strukRefundQr.push(entry)
      return
    }

    if (isLikelyBrizziReceiptText(pageText)) {
      strukVoidBrizzi.push(entry)
      if (!isCardPurchasePage) return
    }

    if (isLikelyLkmFormPage(pageText) && !isCardPurchasePage) {
      return
    }

    receiptPurchase.push({
      merchant_name: firstContentLine,
      branch_office: null,
      merchant_address_lines: [],
      card_type: null,
      card_number: null,
      sale: {
        date: pageDate ?? null,
        time: null,
        batch: null,
        trace_number: null,
        ref_number: null,
        appr: null,
      },
      amount_transaction: pageAmountTransaction,
      tid: pageTid ?? null,
      rawOcrText: pageText,
    })
  })

  return {
    title: firstContentLine,
    retrievedData: {
      tanggalKunjungan: visitDate ?? null,
      dataMerchant: {
        merchantName: firstContentLine,
        MID: null,
        TID: headerTid ?? null,
        Alamat: null,
      },
      keteranganKunjungan: null,
      receiptPurchase,
      strukRefundQr,
      strukVoidBrizzi,
    },
    rawTextSample: ocrText.slice(0, MAX_OCR_CONTEXT_CHARS),
    lkmLabelPairs: parseLabelValueLines(ocrText),
  }
}

function resolveServiceAccount(): GoogleServiceAccount {
  const rawJson = process.env.GOOGLE_VISION_SERVICE_ACCOUNT_JSON?.trim()

  if (rawJson) {
    const parsed = safeJsonParse(rawJson) as Partial<GoogleServiceAccount>
    const projectId = String(parsed.project_id || '').trim()
    const privateKey = String(parsed.private_key || '').replace(/\\n/g, '\n').trim()
    const clientEmail = String(parsed.client_email || '').trim()
    const tokenUri = String(parsed.token_uri || '').trim() || 'https://oauth2.googleapis.com/token'

    if (projectId && privateKey && clientEmail) {
      return {
        project_id: projectId,
        private_key: privateKey,
        client_email: clientEmail,
        token_uri: tokenUri,
      }
    }
  }

  const projectId = String(process.env.GOOGLE_VISION_PROJECT_ID || '').trim()
  const privateKey = String(process.env.GOOGLE_VISION_PRIVATE_KEY || '')
    .replace(/\\n/g, '\n')
    .trim()
  const clientEmail = String(process.env.GOOGLE_VISION_CLIENT_EMAIL || '').trim()
  const tokenUri =
    String(process.env.GOOGLE_VISION_TOKEN_URI || '').trim() ||
    'https://oauth2.googleapis.com/token'

  if (!projectId || !privateKey || !clientEmail) {
    throw new Error(
      'Konfigurasi Google Vision belum lengkap. Isi GOOGLE_VISION_SERVICE_ACCOUNT_JSON atau kombinasi GOOGLE_VISION_PROJECT_ID, GOOGLE_VISION_CLIENT_EMAIL, GOOGLE_VISION_PRIVATE_KEY.',
    )
  }

  return {
    project_id: projectId,
    private_key: privateKey,
    client_email: clientEmail,
    token_uri: tokenUri,
  }
}

function base64UrlEncodeJson(input: unknown): string {
  return Buffer.from(JSON.stringify(input)).toString('base64url')
}

function signJwt(unsignedToken: string, privateKey: string): string {
  const signer = createSign('RSA-SHA256')
  signer.update(unsignedToken)
  signer.end()
  const signature = signer.sign(privateKey).toString('base64url')
  return `${unsignedToken}.${signature}`
}

async function getGoogleAccessToken(
  serviceAccount: GoogleServiceAccount,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', typ: 'JWT' }
  const payload = {
    iss: serviceAccount.client_email,
    scope: GOOGLE_TOKEN_SCOPE,
    aud: serviceAccount.token_uri,
    iat: now,
    exp: now + 3600,
  }

  const unsignedToken = `${base64UrlEncodeJson(header)}.${base64UrlEncodeJson(payload)}`
  const jwt = signJwt(unsignedToken, serviceAccount.private_key)

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: jwt,
  })

  const response = await fetch(serviceAccount.token_uri, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  })

  if (!response.ok) {
    const rawError = await response.text()
    throw new Error(`Gagal mendapatkan access token Google: ${rawError}`)
  }

  const json = (await response.json()) as { access_token?: string }
  const accessToken = String(json.access_token || '').trim()

  if (!accessToken) {
    throw new Error('Access token Google kosong.')
  }

  return accessToken
}

async function runGoogleVisionOcr(
  imageBase64List: string[],
  accessToken: string,
): Promise<string[]> {
  const pageResults: string[] = []

  for (const base64 of imageBase64List) {
    const response = await fetch(GOOGLE_OCR_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: [
          {
            image: {
              content: base64,
            },
            features: [
              {
                type: 'DOCUMENT_TEXT_DETECTION',
              },
            ],
          },
        ],
      }),
    })

    if (!response.ok) {
      const rawError = await response.text()
      throw new Error(`Google Vision OCR gagal: ${rawError}`)
    }

    const json = (await response.json()) as {
      responses?: Array<{
        error?: { message?: string }
        fullTextAnnotation?: { text?: string }
        textAnnotations?: Array<{ description?: string }>
      }>
    }

    const result = json.responses?.[0]
    if (result?.error?.message) {
      throw new Error(`Google Vision OCR error: ${result.error.message}`)
    }

    const text =
      result?.fullTextAnnotation?.text || result?.textAnnotations?.[0]?.description || ''
    pageResults.push(text.trim())
  }

  return pageResults
}

async function extractFullOcrTextFromGoogle(
  imageBase64List: string[],
): Promise<string> {
  const serviceAccount = resolveServiceAccount()
  const accessToken = await getGoogleAccessToken(serviceAccount)
  const pages = await runGoogleVisionOcr(imageBase64List, accessToken)

  const merged = pages
    .map((pageText, index) => {
      const content = pageText || '(tidak ada teks terbaca)'
      return `[PAGE ${index + 1}]\n${content}`
    })
    .join('\n\n')
    .trim()

  if (!merged) {
    throw new Error('Google Vision tidak mengembalikan teks OCR.')
  }

  return merged
}

async function parseImagesWithVision(
  imageDataUrls: string[],
  fullOcrText: string,
): Promise<Record<string, unknown>> {
  const hasJsonPayload = imageDataUrls.length === 1 && imageDataUrls[0].startsWith('data:text/plain;base64,')

  if (hasJsonPayload) {
    const raw = decodeDataUrl(imageDataUrls[0])
    const parsed = safeJsonParse(raw) as JsonObject
    const normalized = ensureRetrievedDataShape(enrichParsedWithLkmFields(parsed))
    return ensureMerchantNameFromOcr(normalized, fullOcrText)
  }

  const parsed = parseOcrTextToJson(fullOcrText)
  const normalized = ensureRetrievedDataShape(enrichParsedWithLkmFields(parsed))
  return ensureMerchantNameFromOcr(normalized, fullOcrText)
}

export async function POST(request: NextRequest) {
  try {
    const session = getSessionFromRequest(request)
    if (!session) {
      return NextResponse.json({ error: 'Sesi login tidak valid. Silakan login ulang.' }, { status: 401 })
    }

    const formData = await withTimeout(
      request.formData(),
      TOTAL_REQUEST_TIMEOUT_MS,
      'Request timeout saat membaca form data.',
    )

    const { imageDataUrls, imageBase64List, pageCount } = await withTimeout(
      getImageDataUrlsFromFormData(formData),
      TOTAL_REQUEST_TIMEOUT_MS,
      'Timeout saat membaca image dari frontend.',
    )

    const ocrText = await withTimeout(
      extractFullOcrTextFromGoogle(imageBase64List),
      VISION_TIMEOUT_MS + 20_000,
      'Timeout saat ekstraksi OCR full text via Google Vision.',
    )

    const parsed = await withTimeout(
      parseImagesWithVision(imageDataUrls, ocrText),
      VISION_TIMEOUT_MS,
      'Timeout saat memproses hasil OCR.',
    )
    const validation = validateLkmResult(parsed)

    return NextResponse.json({
      source: 'upload',
      parseMode: 'frontend_pdf_to_image_google_vision',
      pageCount,
      textLength: ocrText.length,
      ocrText,
      result: parsed,
      validation,
      parserInstruction: JSON_INSTRUCTION,
    })
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Terjadi kesalahan tak terduga.'

    const status = error instanceof TimeoutError ? 504 : 500
    return NextResponse.json({ error: message }, { status })
  }
}

export type ValidationStatus = 'VALID' | 'TIDAK_VALID'

export type ValidationRuleResult = {
  ruleCode: string
  title: string
  passed: boolean
  reason: string
  evidence: Record<string, unknown>
}

export type ValidationResult = {
  status: ValidationStatus
  score: number
  summary: string
  ruleResults: ValidationRuleResult[]
}

type JsonObject = Record<string, unknown>

type MerchantData = {
  merchantName: string | null
  MID: string | null
  TID: string | null
  Alamat: string | null
}

type ReceiptSale = {
  sale?: {
    date?: string | null
  }
  amount_transaction?: number | string | null
  tid?: string | null
  terminal_id?: string | null
  rawOcrText?: string | null
}

type GenericReceipt = {
  date?: string | null
  tid?: string | null
  terminal_id?: string | null
  time?: string | null
  merchant?: string | null
  paymentMethod?: string | null
  subtotal?: number | string | null
  total?: number | string | null
  items?: unknown
  rawOcrText?: string | null
}

const VISIT_KEYWORDS = ['jarak jauh', 'online', 'remote']

function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }

  if (typeof value !== 'string') return null

  const normalized = value.trim().replace(/[^0-9,.-]/g, '')
  if (!normalized) return null

  const lastComma = normalized.lastIndexOf(',')
  const lastDot = normalized.lastIndexOf('.')

  let candidate = normalized
  if (lastComma >= 0 && lastDot >= 0) {
    candidate =
      lastComma > lastDot
        ? normalized.replace(/\./g, '').replace(',', '.')
        : normalized.replace(/,/g, '')
  } else if (lastComma >= 0) {
    const decimalDigits = normalized.length - lastComma - 1
    candidate =
      decimalDigits > 0 && decimalDigits <= 2
        ? normalized.replace(',', '.')
        : normalized.replace(/,/g, '')
  }

  const parsed = Number(candidate)
  return Number.isFinite(parsed) ? parsed : null
}

function getCurrentMonthYear(timeZone: string): { month: number; year: number } {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  })

  const parts = formatter.formatToParts(new Date())
  const month = Number(parts.find((part) => part.type === 'month')?.value)
  const year = Number(parts.find((part) => part.type === 'year')?.value)

  return { month, year }
}

function parseDateMonthYear(raw: string): { day?: number; month: number; year: number } | null {
  const text = raw.trim()
  if (!text) return null
  const currentYear = getCurrentMonthYear('Asia/Jakarta').year
  const normalizeYear = (value: number): number => (value < 100 ? value + 2000 : value)
  const isPlausibleYear = (year: number): boolean => year >= 2000 && year <= currentYear + 1

  const isoNumeric = text.match(/\b(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})\b/)
  if (isoNumeric) {
    const year = normalizeYear(Number(isoNumeric[1]))
    const month = Number(isoNumeric[2])
    const day = Number(isoNumeric[3])

    if (
      Number.isInteger(day) &&
      Number.isInteger(month) &&
      Number.isInteger(year) &&
      isPlausibleYear(year) &&
      month >= 1 &&
      month <= 12
    ) {
      return { day, month, year }
    }
  }

  const dmyNumeric = text.match(/\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})\b/)
  if (dmyNumeric) {
    const day = Number(dmyNumeric[1])
    const month = Number(dmyNumeric[2])
    const year = normalizeYear(Number(dmyNumeric[3]))

    if (
      Number.isInteger(day) &&
      Number.isInteger(month) &&
      Number.isInteger(year) &&
      isPlausibleYear(year) &&
      month >= 1 &&
      month <= 12
    ) {
      return { day, month, year }
    }
  }

  const monthNameMap: Record<string, number> = {
    jan: 1,
    january: 1,
    feb: 2,
    february: 2,
    mar: 3,
    march: 3,
    apr: 4,
    may: 5,
    jun: 6,
    june: 6,
    jul: 7,
    july: 7,
    aug: 8,
    sep: 9,
    september: 9,
    oct: 10,
    october: 10,
    nov: 11,
    november: 11,
    dec: 12,
    december: 12,
    januari: 1,
    februari: 2,
    maret: 3,
    mei: 5,
    juni: 6,
    juli: 7,
    agustus: 8,
    oktober: 10,
    desember: 12,
  }

  const monthNamePattern =
    'jan|january|feb|february|mar|march|apr|april|may|mei|jun|june|jul|july|aug|august|sep|september|oct|october|okt|nov|november|dec|december|des|januari|februari|maret|juni|juli|agustus|oktober|desember'
  const textualMatch = text
    .toLowerCase()
    .match(new RegExp(`\\b(\\d{1,2})\\s+(${monthNamePattern})\\s+(\\d{2,4})\\b`, 'i'))

  if (textualMatch) {
    const day = Number(textualMatch[1])
    const month = monthNameMap[textualMatch[2]]
    const year = normalizeYear(Number(textualMatch[3]))

    if (
      Number.isInteger(day) &&
      Number.isInteger(month) &&
      Number.isInteger(year) &&
      isPlausibleYear(year) &&
      month >= 1 &&
      month <= 12
    ) {
      return { day, month, year }
    }
  }

  const words = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
  const dayToken = words.find((token) => /^\d{1,2}$/.test(token))
  const yearToken =
    words.find((token) => /^\d{4}$/.test(token)) ??
    words.find((token) => /^\d{2}$/.test(token))
  const monthToken = words.find((token) => monthNameMap[token] !== undefined)

  if (yearToken && monthToken) {
    const year = normalizeYear(Number(yearToken))
    if (!isPlausibleYear(year)) return null

    return {
      day: dayToken ? Number(dayToken) : undefined,
      month: monthNameMap[monthToken],
      year,
    }
  }

  return null
}

function formatParsedDate(value: { day?: number; month: number; year: number }): string {
  const day = Number.isInteger(value.day) ? Number(value.day) : 1
  return `${String(day).padStart(2, '0')}/${String(value.month).padStart(2, '0')}/${value.year}`
}

function extractTerminalId(input: unknown): string | null {
  const normalizeTid = (value: string | null): string | null => {
    if (!value) return null
    const normalized = value
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, '')
      .trim()

    if (!normalized) return null
    if (!/[0-9]/.test(normalized)) return null
    if (normalized.length < 6 || normalized.length > 20) return null
    return normalized
  }

  if (!input) return null

  if (typeof input === 'string') {
    const regex = /(?:terminal\s*id|\btid\b)\s*[:#-]?\s*([a-z0-9-]{4,})/gi
    let match: RegExpExecArray | null = regex.exec(input)
    while (match) {
      const tid = normalizeTid(match[1] ?? null)
      if (tid) return tid
      match = regex.exec(input)
    }
    return normalizeTid(input)
  }

  if (typeof input === 'object' && !Array.isArray(input)) {
    const record = input as Record<string, unknown>
    const directTid = asString(record.tid) ?? asString(record.terminal_id) ?? asString(record.TID)
    const normalizedDirectTid = normalizeTid(directTid)
    if (normalizedDirectTid) return normalizedDirectTid

    const raw = asString(record.rawOcrText)
    if (raw) return extractTerminalId(raw)
  }

  return null
}

function isRp6(amount: unknown): boolean {
  const normalized = asNumber(amount)
  return normalized !== null && Math.abs(normalized - 6) < 0.0001
}

function hasRp6TransactionText(rawText: unknown): boolean {
  const text = (asString(rawText) || '').toLowerCase()
  if (!text) return false

  const hasRp6 = /\b(?:rp|idr)\s*[:.]?\s*0*6(?:[,.]0{1,2})?\b/.test(text)
  if (!hasRp6) return false

  const hasLkmChecklistSignals =
    /\blaporan\s+kunjungan\s+merchant\b/.test(text) ||
    /\bpengecekan\/aktivitas\/informasi\b/.test(text) ||
    /\bsale\s+kk\/kd\b/.test(text)
  const hasReceiptSignals =
    /\b(terminal\s*id|merchant\s*id|trace|appr|batch|ref(?:f)?\s*no|card\s*type|void\s+sale|struk)\b/.test(
      text,
    )

  if (hasLkmChecklistSignals && !hasReceiptSignals) return false

  const hasTransactionContext =
    /\b(sale|trx|transaksi|amount|jumlah)\b/.test(text) ||
    /\b(pm\s*trx6|trx6)\b/.test(text)

  return hasTransactionContext
}

function uniqueNonNull(values: Array<string | null>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))]
}

function getMerchantData(result: JsonObject): MerchantData {
  const retrieved =
    result.retrievedData && typeof result.retrievedData === 'object'
      ? (result.retrievedData as JsonObject)
      : {}

  const rawMerchant =
    retrieved.dataMerchant && typeof retrieved.dataMerchant === 'object'
      ? (retrieved.dataMerchant as JsonObject)
      : {}

  const lkmFields =
    result.lkmFields && typeof result.lkmFields === 'object'
      ? (result.lkmFields as Record<string, unknown>)
      : {}

  const fallbackHeaderTid = extractTerminalId({
    tid: lkmFields.tid,
    terminal_id: lkmFields.terminal_id ?? lkmFields.terminalid,
  })

  return {
    merchantName: asString(rawMerchant.merchantName),
    MID: asString(rawMerchant.MID),
    TID: extractTerminalId({ TID: rawMerchant.TID }) ?? fallbackHeaderTid ?? null,
    Alamat: asString(rawMerchant.Alamat),
  }
}

function getKeteranganKunjungan(result: JsonObject): string {
  const retrieved =
    result.retrievedData && typeof result.retrievedData === 'object'
      ? (result.retrievedData as JsonObject)
      : {}

  const fromRetrieved = asString(retrieved.keteranganKunjungan)
  if (fromRetrieved) return fromRetrieved

  const lkmFields =
    result.lkmFields && typeof result.lkmFields === 'object'
      ? (result.lkmFields as Record<string, unknown>)
      : {}

  const keys = ['keterangan_kunjungan', 'keterangan', 'catatan_kunjungan']
  for (const key of keys) {
    const value = lkmFields[key]
    if (Array.isArray(value)) {
      const first = value.find((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
      if (first) return first
    }

    if (typeof value === 'string' && value.trim()) {
      return value
    }
  }

  return ''
}

function getTanggalKunjungan(result: JsonObject): string | null {
  const retrieved =
    result.retrievedData && typeof result.retrievedData === 'object'
      ? (result.retrievedData as JsonObject)
      : {}

  const fromRetrieved = asString(retrieved.tanggalKunjungan)
  if (fromRetrieved) return fromRetrieved

  const lkmFields =
    result.lkmFields && typeof result.lkmFields === 'object'
      ? (result.lkmFields as Record<string, unknown>)
      : {}

  const keys = ['tanggal_kunjungan', 'tgl_kunjungan', 'tanggal']
  for (const key of keys) {
    const value = lkmFields[key]

    if (Array.isArray(value)) {
      const first = value.find(
        (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
      )
      if (first) return first
    }

    if (typeof value === 'string' && value.trim()) {
      return value
    }
  }

  return null
}

function getTableKeterangan(result: JsonObject): string {
  const lkmFields =
    result.lkmFields && typeof result.lkmFields === 'object'
      ? (result.lkmFields as Record<string, unknown>)
      : {}

  const keys = ['keterangan', 'tabel_keterangan', 'table_keterangan']
  for (const key of keys) {
    const value = lkmFields[key]

    if (Array.isArray(value)) {
      const texts = value
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map((entry) => entry.trim())
      if (texts.length > 0) return texts.join(' ')
    }

    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }

  return ''
}

function hasVisitKeyword(text: string): boolean {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim()
  if (!normalized) return false

  return VISIT_KEYWORDS.some((keyword) => normalized.includes(keyword))
}

function hasAllVisitKeywords(text: string): boolean {
  const normalized = text.toLowerCase().replace(/\s+/g, ' ').trim()
  if (!normalized) return false

  return VISIT_KEYWORDS.every((keyword) => normalized.includes(keyword))
}

function collectCardSales(result: JsonObject): ReceiptSale[] {
  const retrieved =
    result.retrievedData && typeof result.retrievedData === 'object'
      ? (result.retrievedData as JsonObject)
      : {}

  if (!Array.isArray(retrieved.receiptPurchase)) return []
  return retrieved.receiptPurchase.filter(
    (entry): entry is ReceiptSale =>
      Boolean(
        entry &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          isMeaningfulCardSale(entry as ReceiptSale),
      ),
  )
}

function isMeaningfulCardSale(entry: ReceiptSale): boolean {
  const date = asString(entry.sale?.date)
  const amount = asNumber(entry.amount_transaction)
  const rawText = (asString(entry.rawOcrText) || '').toLowerCase()
  const hasBrizziSignals = /(info|fo|void)?\s*saldo\s+brizzi/.test(rawText)
  const hasSaleKeyword = /\b(sale|void\s+sale)\b/.test(rawText)
  const hasCardKeyword = /\b(debit|credit|card\s*type|chip)\b/.test(rawText)
  const hasReceiptSignals =
    /\b(terminal\s*id|merchant\s*id|trace|appr|batch|ref\s*no)\b/.test(rawText)
  const hasChecklistNoise =
    /\blaporan\s+kunjungan\s+merchant\b/.test(rawText) ||
    /\bpengecekan\/aktivitas\/informasi\b/.test(rawText) ||
    /\bsale\s+kk\/kd\b/.test(rawText)

  // Jangan salah klasifikasi struk saldo Brizzi sebagai transaksi Sale kartu.
  if (hasBrizziSignals && !/\bsale\b/.test(rawText)) {
    return false
  }

  if (hasChecklistNoise && amount === null && !hasReceiptSignals) {
    return false
  }

  const hasStrongSignals =
    amount !== null ||
    (Boolean(date) &&
      (/\bamount\s+transaction|jumlah\s+transaksi|void\s+sale|card\s*type\b/.test(rawText) ||
        (hasSaleKeyword && (hasReceiptSignals || hasCardKeyword)))) ||
    (hasSaleKeyword && (hasReceiptSignals || hasCardKeyword)) ||
    (hasCardKeyword && hasReceiptSignals)

  return hasStrongSignals
}

function collectQrisReceipts(result: JsonObject): GenericReceipt[] {
  const retrieved =
    result.retrievedData && typeof result.retrievedData === 'object'
      ? (result.retrievedData as JsonObject)
      : {}

  if (!Array.isArray(retrieved.strukRefundQr)) return []
  return retrieved.strukRefundQr.filter(
    (entry): entry is GenericReceipt =>
      Boolean(
        entry &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          isMeaningfulQrisReceipt(entry as GenericReceipt),
      ),
  )
}

function collectBrizziReceipts(result: JsonObject): GenericReceipt[] {
  const retrieved =
    result.retrievedData && typeof result.retrievedData === 'object'
      ? (result.retrievedData as JsonObject)
      : {}

  if (!Array.isArray(retrieved.strukVoidBrizzi)) return []
  return retrieved.strukVoidBrizzi.filter(
    (entry): entry is GenericReceipt =>
      Boolean(
        entry &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          isMeaningfulBrizziReceipt(entry as GenericReceipt),
      ),
  )
}

function hasTransactionKeyword(text: string): boolean {
  const normalized = text.toLowerCase()
  const keywords = [
    'rp',
    'idr',
    'total',
    'subtotal',
    'trace',
    'ref',
    'appr',
    'batch',
    'trx',
    'transaction',
    'stan',
    'auth',
    'rrn',
  ]
  return keywords.some((keyword) => normalized.includes(keyword))
}

function normalizeForFuzzyMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function levenshteinDistance(a: string, b: string): number {
  const rows = a.length + 1
  const cols = b.length + 1
  const dp: number[][] = Array.from({ length: rows }, () => Array(cols).fill(0))

  for (let i = 0; i < rows; i += 1) dp[i][0] = i
  for (let j = 0; j < cols; j += 1) dp[0][j] = j

  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      )
    }
  }

  return dp[a.length][b.length]
}

function similarityScore(a: string, b: string): number {
  if (!a && !b) return 1
  const distance = levenshteinDistance(a, b)
  return 1 - distance / Math.max(a.length, b.length)
}

function hasBrizziPhraseWithFuzzy(rawText: string): boolean {
  const normalized = normalizeForFuzzyMatch(rawText)
  if (!normalized) return false

  if (/(?:\binfo\b|\bfo\b|\bufo\b)?\s*saldo\s+brizz[a-z0-9]*/.test(normalized)) {
    return true
  }

  if (/\bvoid\s+brizz[a-z0-9]*\b/.test(normalized)) {
    return true
  }

  const targets = ['info saldo brizzi', 'fo saldo brizzi', 'saldo brizzi']
  const tokens = normalized.split(' ').filter(Boolean)
  for (let i = 0; i < tokens.length; i += 1) {
    for (let size = 2; size <= 4; size += 1) {
      const window = tokens.slice(i, i + size).join(' ')
      if (!window || !window.includes('saldo')) continue

      const matched = targets.some((target) => similarityScore(window, target) >= 0.74)
      if (matched) return true
    }
  }

  return false
}

function hasMeaningfulReceiptData(
  receipt: GenericReceipt,
  weakTitlePatterns: RegExp[],
): boolean {
  const tid = asString(receipt.tid) ?? asString(receipt.terminal_id)
  const date = asString(receipt.date)
  const time = asString(receipt.time)
  const merchant = asString(receipt.merchant)
  const paymentMethod = asString(receipt.paymentMethod)
  const subtotal = asNumber(receipt.subtotal)
  const total = asNumber(receipt.total)
  const raw = asString(receipt.rawOcrText)
  const itemsCount = Array.isArray(receipt.items) ? receipt.items.length : 0

  const hasStructuredTransactionSignals =
    Boolean(tid) ||
    Boolean(date) ||
    Boolean(time) ||
    subtotal !== null ||
    total !== null ||
    Boolean(paymentMethod) ||
    itemsCount > 0

  if (hasStructuredTransactionSignals) {
    return true
  }

  const combinedText = [merchant, raw].filter(Boolean).join(' ').toLowerCase().trim()
  if (!combinedText) {
    return false
  }

  if (weakTitlePatterns.some((pattern) => pattern.test(combinedText))) {
    return false
  }

  return hasTransactionKeyword(combinedText)
}

function isMeaningfulQrisReceipt(receipt: GenericReceipt): boolean {
  const merchantText = (asString(receipt.merchant) || '').toLowerCase()
  const rawText = (asString(receipt.rawOcrText) || '').toLowerCase()
  const paymentMethodText = (asString(receipt.paymentMethod) || '').toLowerCase()
  const combined = `${merchantText} ${paymentMethodText} ${rawText}`.trim()
  const hasQrisSignal =
    /\bqris\b/.test(combined) ||
    /\bqr(?:\s|-)?pay\b/.test(combined) ||
    /\bpayment\s+qris\b/.test(combined)

  if (!hasQrisSignal) {
    return false
  }

  // Beberapa struk QRIS menggunakan judul "QRIS PAY".
  if (merchantText.includes('qris pay') || rawText.includes('qris pay')) {
    return true
  }

  return hasMeaningfulReceiptData(receipt, [
    /^\s*struk\s+refund\s+qr(?:is)?\s*$/i,
    /^\s*qris?\s*$/i,
  ])
}

function isMeaningfulBrizziReceipt(receipt: GenericReceipt): boolean {
  const merchantText = (asString(receipt.merchant) || '').toLowerCase()
  const rawText = (asString(receipt.rawOcrText) || '').toLowerCase()
  const combined = `${merchantText} ${rawText}`.trim()

  // OCR bisa kehilangan huruf awal/akhir kata (contoh: "FO SALDO BRIZZT").
  if (hasBrizziPhraseWithFuzzy(combined)) {
    return true
  }

  const hasBrizziWordLike = /\bbrizz[a-z0-9]*\b/.test(combined)
  const hasSaldoSignals = /\b(saldo|saldo\s+akhir|jumlah\s+saldo)\b/.test(combined)
  const hasSaldoAmount = /\b(?:rp|idr)\s*[0-9]/.test(combined)

  return hasBrizziWordLike && hasSaldoSignals && hasSaldoAmount
}

function isInfoSaldoBrizziReceipt(receipt: GenericReceipt): boolean {
  const merchantText = normalizeForFuzzyMatch(asString(receipt.merchant) || '')
  const rawText = normalizeForFuzzyMatch(asString(receipt.rawOcrText) || '')
  const combined = `${merchantText} ${rawText}`.trim()
  if (!combined) return false

  return /(?:\binfo\b|\bfo\b|\bufo\b)\s+saldo\s+brizz[a-z0-9]*/.test(combined)
}

function collectTransactionDates(
  cards: ReceiptSale[],
  qris: GenericReceipt[],
  brizzi: GenericReceipt[],
): string[] {
  const cardDates = cards
    .map((entry) => asString(entry.sale?.date))
    .filter((entry): entry is string => Boolean(entry))

  const qrisDates = qris
    .map((entry) => asString(entry.date))
    .filter((entry): entry is string => Boolean(entry))

  const brizziDates = brizzi
    .map((entry) => asString(entry.date))
    .filter((entry): entry is string => Boolean(entry))

  return [...cardDates, ...qrisDates, ...brizziDates]
}

export function validateLkmResult(result: JsonObject): ValidationResult {
  const merchant = getMerchantData(result)
  const tanggalKunjungan = getTanggalKunjungan(result)
  const keteranganKunjungan = getKeteranganKunjungan(result)
  const tableKeterangan = getTableKeterangan(result)
  const keywordSourceText = [keteranganKunjungan, tableKeterangan]
    .filter((entry) => entry.trim().length > 0)
    .join(' ')
    .trim()
  const hasKeyword = hasVisitKeyword(keywordSourceText)
  const hasAllVisitKeyword = hasAllVisitKeywords(keywordSourceText)
  const hasKeywordInKeteranganKunjungan = hasVisitKeyword(keteranganKunjungan)
  const hasKeywordInTableKeterangan = hasVisitKeyword(tableKeterangan)
  const hasKeywordForBrizziOnly =
    hasKeywordInKeteranganKunjungan || hasKeywordInTableKeterangan

  const cardSales = collectCardSales(result)
  const qrisReceipts = collectQrisReceipts(result)
  const brizziReceipts = collectBrizziReceipts(result)
  const retrieved =
    result.retrievedData && typeof result.retrievedData === 'object'
      ? (result.retrievedData as JsonObject)
      : {}
  const rawReceiptPurchase = Array.isArray(retrieved.receiptPurchase)
    ? (retrieved.receiptPurchase as ReceiptSale[])
    : []
  const rawQrisReceipts = Array.isArray(retrieved.strukRefundQr)
    ? (retrieved.strukRefundQr as GenericReceipt[])
    : []
  const rawBrizziReceipts = Array.isArray(retrieved.strukVoidBrizzi)
    ? (retrieved.strukVoidBrizzi as GenericReceipt[])
    : []

  const hasCardTransactions = cardSales.length > 0
  const hasQrisTransactions = qrisReceipts.length > 0
  const hasBrizziTransactions = brizziReceipts.length > 0
  const infoSaldoBrizziReceipts = brizziReceipts.filter((entry) =>
    isInfoSaldoBrizziReceipt(entry),
  )
  const hasOnlyInfoSaldoBrizzi =
    infoSaldoBrizziReceipts.length > 0 &&
    infoSaldoBrizziReceipts.length === brizziReceipts.length
  const isQrisOnly = hasQrisTransactions && !hasCardTransactions && !hasBrizziTransactions
  const isBrizziOnly =
    hasOnlyInfoSaldoBrizzi && !hasCardTransactions && !hasQrisTransactions

  const headerTid = merchant.TID
  const receiptTids = uniqueNonNull([
    ...cardSales.map((entry) => extractTerminalId(entry)),
    ...qrisReceipts.map((entry) => extractTerminalId(entry)),
    ...brizziReceipts.map((entry) => extractTerminalId(entry)),
  ])

  const allReceiptTidMatches =
    Boolean(headerTid) &&
    receiptTids.length > 0 &&
    receiptTids.every((tid) => tid === headerTid)

  const rule1: ValidationRuleResult = {
    ruleCode: 'R1_TID_MATCH',
    title: 'TID header sesuai dengan semua Terminal ID struk',
    passed: allReceiptTidMatches,
    reason: allReceiptTidMatches
      ? 'Semua Terminal ID pada struk sesuai dengan TID Data Merchant.'
      : 'Terdapat perbedaan TID header vs Terminal ID struk, atau data TID tidak lengkap.',
    evidence: {
      headerTid,
      receiptTids,
    },
  }

  const hasCardSaleRp6FromCardReceipts = cardSales.some(
    (entry) =>
      isRp6(entry.amount_transaction) || hasRp6TransactionText(entry.rawOcrText),
  )
  const hasSaleRp6FromAnyReceiptRaw = [
    ...rawReceiptPurchase.map((entry) => asString(entry.rawOcrText)),
    ...rawQrisReceipts.map((entry) => asString(entry.rawOcrText)),
    ...rawBrizziReceipts.map((entry) => asString(entry.rawOcrText)),
  ].some((rawText) => hasRp6TransactionText(rawText))
  const hasCardSaleRp6 = hasCardSaleRp6FromCardReceipts || hasSaleRp6FromAnyReceiptRaw
  const allowedByQrisKeyword = hasQrisTransactions && hasKeyword
  const allowedByBrizziOnly = isBrizziOnly

  const rule2Passed = hasCardSaleRp6 || allowedByQrisKeyword || allowedByBrizziOnly
  const rule2: ValidationRuleResult = {
    ruleCode: 'R2_CARD_RP6_OR_EXCEPTION',
    title: 'Ada transaksi kartu sale Rp6, atau QRIS PAY ber-keyword, atau Brizzi-only',
    passed: rule2Passed,
    reason: rule2Passed
      ? hasCardSaleRp6
        ? 'Transaksi kartu sale Rp6 ditemukan.'
        : allowedByBrizziOnly
        ? 'Dokumen hanya berisi struk Info Saldo BRIZZI, sehingga rule ini dianggap lolos.'
        : 'QRIS PAY diperbolehkan untuk nominal Rp6 maupun nominal lain karena keyword kunjungan ditemukan.'
      : 'Tidak ditemukan transaksi kartu sale Rp6, QRIS PAY belum memenuhi syarat keyword, dan dokumen bukan Brizzi-only.',
    evidence: {
      cardAmounts: cardSales.map((entry) => asNumber(entry.amount_transaction)),
      hasCardSaleRp6,
      hasCardSaleRp6FromCardReceipts,
      hasSaleRp6FromAnyReceiptRaw,
      hasQrisTransactions,
      allowedByQrisKeyword,
      isBrizziOnly,
      allowedByBrizziOnly,
      hasBrizziTransactions,
      hasOnlyInfoSaldoBrizzi,
      brizziReceiptCount: brizziReceipts.length,
      infoSaldoBrizziReceiptCount: infoSaldoBrizziReceipts.length,
      hasKeyword,
      keteranganKunjungan,
      tableKeterangan,
      keywordSourceText,
      tanggalKunjungan,
    },
  }

  const transactionDates = collectTransactionDates(cardSales, qrisReceipts, brizziReceipts)
  const kunjunganDateParsed = tanggalKunjungan ? parseDateMonthYear(tanggalKunjungan) : null
  const currentMonthYear = kunjunganDateParsed
    ? { month: kunjunganDateParsed.month, year: kunjunganDateParsed.year }
    : getCurrentMonthYear('Asia/Jakarta')

  const dateChecks = transactionDates.map((dateText) => {
    const parsed = parseDateMonthYear(dateText)
    return {
      raw: dateText,
      parsed,
      inCurrentMonth:
        parsed !== null &&
        parsed.month === currentMonthYear.month &&
        parsed.year === currentMonthYear.year,
    }
  })

  const parsedDateChecks = dateChecks.filter(
    (entry): entry is (typeof dateChecks)[number] & { parsed: { month: number; year: number } } =>
      entry.parsed !== null,
  )

  const referenceDateText = kunjunganDateParsed
    ? formatParsedDate(kunjunganDateParsed)
    : `${String(1).padStart(2, '0')}/${String(currentMonthYear.month).padStart(2, '0')}/${currentMonthYear.year}`

  const similarityChecks = parsedDateChecks.map((entry) => {
    const transactionDateText = formatParsedDate(entry.parsed)
    const similarityPercent = Math.round(similarityScore(referenceDateText, transactionDateText) * 100)
    return {
      raw: entry.raw,
      transactionDateText,
      referenceDateText,
      similarityPercent,
      inCurrentMonth: entry.inCurrentMonth,
    }
  })

  const allDatesExactMatch =
    similarityChecks.length > 0 &&
    similarityChecks.every((entry) => entry.similarityPercent === 100)
  const hasSimilarityBelow50 = similarityChecks.some((entry) => entry.similarityPercent < 50)
  const hasSimilarityBetween50And99 = similarityChecks.some(
    (entry) => entry.similarityPercent >= 50 && entry.similarityPercent < 100,
  )

  const rule3Passed = allDatesExactMatch

  const rule3: ValidationRuleResult = {
    ruleCode: 'R3_PERIOD_CURRENT_MONTH',
    title: 'Periode transaksi berada pada bulan berjalan',
    passed: rule3Passed,
    reason: rule3Passed
      ? 'Semua tanggal transaksi identik dengan tanggal acuan kunjungan (100%).'
      : parsedDateChecks.length === 0
      ? 'Tanggal transaksi tidak berhasil diparse dari OCR.'
      : hasSimilarityBelow50
      ? 'Tidak valid: terdapat tanggal transaksi dengan kemiripan di bawah 50% terhadap tanggal acuan.'
      : hasSimilarityBetween50And99
      ? 'Perlu pengecekan manual: kemiripan tanggal transaksi di atas 50% namun belum 100%.'
      : 'Tanggal transaksi tidak sesuai tanggal acuan.',
    evidence: {
      currentMonth: currentMonthYear.month,
      currentYear: currentMonthYear.year,
      referenceDateSource: kunjunganDateParsed ? 'tanggalKunjungan' : 'serverTimeAsiaJakarta',
      tanggalKunjungan,
      referenceDateText,
      dateChecks,
      similarityChecks,
      threshold: {
        valid: 100,
        manualCheckAbove: 50,
      },
      parsedDateCount: parsedDateChecks.length,
      unreadableDateCount: dateChecks.length - parsedDateChecks.length,
    },
  }

  const hasCardAndQrisTogether = hasCardTransactions && hasQrisTransactions
  const rule4Passed = !isQrisOnly || hasAllVisitKeyword
  const rule4: ValidationRuleResult = {
    ruleCode: 'R4_QRIS_REQUIRES_KEYWORD',
    title:
      'QRIS-only (QRIS PAY) wajib memuat keyword jarak jauh, remote, online',
    passed: rule4Passed,
    reason: rule4Passed
      ? isQrisOnly
        ? 'Dokumen QRIS-only dan seluruh keyword wajib (jarak jauh, remote, online) ditemukan pada keterangan kunjungan.'
        : hasCardAndQrisTogether
        ? 'Dokumen memuat Sale kartu dan QRIS. Rule keyword QRIS-only tidak diterapkan.'
        : 'Dokumen bukan kasus QRIS-only.'
      : 'Dokumen QRIS-only, namun keterangan kunjungan belum memuat seluruh keyword wajib: jarak jauh, remote, online.',
    evidence: {
      isQrisOnly,
      hasCardAndQrisTogether,
      hasCardTransactions,
      hasQrisTransactions,
      hasAllVisitKeyword,
      keteranganKunjungan,
      tableKeterangan,
      keywordSourceText,
      requiredKeywords: VISIT_KEYWORDS,
    },
  }

  const rule5Passed = !isBrizziOnly || hasKeywordForBrizziOnly
  const rule5: ValidationRuleResult = {
    ruleCode: 'R5_BRIZZI_ONLY_REQUIRES_KEYWORD',
    title: 'Brizzi-only wajib keyword di tabel keterangan atau keterangan kunjungan',
    passed: rule5Passed,
    reason: rule5Passed
      ? isBrizziOnly
        ? 'Brizzi-only disertai keyword pada tabel keterangan atau keterangan kunjungan.'
        : 'Dokumen bukan kasus Brizzi-only.'
      : 'Brizzi-only tanpa keyword (jarak jauh/remote/online) pada tabel keterangan maupun keterangan kunjungan.',
    evidence: {
      isBrizziOnly,
      hasCardTransactions,
      hasQrisTransactions,
      hasBrizziTransactions,
      hasOnlyInfoSaldoBrizzi,
      hasKeywordInKeteranganKunjungan,
      hasKeywordInTableKeterangan,
      hasKeywordForBrizziOnly,
      tableKeterangan,
      keteranganKunjungan,
      brizziReceiptCount: brizziReceipts.length,
      infoSaldoBrizziReceiptCount: infoSaldoBrizziReceipts.length,
    },
  }

  const ruleResults = [rule1, rule2, rule3, rule4, rule5]
  const passedCount = ruleResults.filter((rule) => rule.passed).length
  const score = Math.round((passedCount / ruleResults.length) * 100)
  const status: ValidationStatus = ruleResults.every((rule) => rule.passed)
    ? 'VALID'
    : 'TIDAK_VALID'

  return {
    status,
    score,
    summary:
      status === 'VALID'
        ? 'Dokumen memenuhi seluruh ketentuan validasi LKM.'
        : 'Dokumen tidak memenuhi satu atau lebih ketentuan validasi LKM.',
    ruleResults,
  }
}

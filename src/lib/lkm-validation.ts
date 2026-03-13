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

const KEYWORD_REGEX = /\b(jarak\s+jauh|online|remote)\b/i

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

  const numeric = text.match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})/)
  if (numeric) {
    const day = Number(numeric[1])
    const month = Number(numeric[2])
    let year = Number(numeric[3])
    if (year < 100) year += 2000

    if (
      Number.isInteger(day) &&
      Number.isInteger(month) &&
      Number.isInteger(year) &&
      month >= 1 &&
      month <= 12
    ) {
      return { day, month, year }
    }
  }

  const monthNameMap: Record<string, number> = {
    jan: 1,
    feb: 2,
    mar: 3,
    apr: 4,
    may: 5,
    jun: 6,
    jul: 7,
    aug: 8,
    sep: 9,
    oct: 10,
    nov: 11,
    dec: 12,
    januari: 1,
    februari: 2,
    maret: 3,
    april: 4,
    mei: 5,
    juni: 6,
    juli: 7,
    agustus: 8,
    september: 9,
    oktober: 10,
    november: 11,
    desember: 12,
  }

  const words = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
  const yearToken = words.find((token) => /^\d{4}$/.test(token))
  const monthToken = words.find((token) => monthNameMap[token] !== undefined)

  if (yearToken && monthToken) {
    return {
      month: monthNameMap[monthToken],
      year: Number(yearToken),
    }
  }

  return null
}

function extractTerminalId(input: unknown): string | null {
  if (!input) return null

  if (typeof input === 'string') {
    const match = input.match(/(?:terminal\s*id|\btid\b)\s*[:#-]?\s*([a-z0-9]+)/i)
    return match?.[1]?.trim().toUpperCase() ?? null
  }

  if (typeof input === 'object' && !Array.isArray(input)) {
    const record = input as Record<string, unknown>
    const directTid = asString(record.tid) ?? asString(record.terminal_id)
    if (directTid) return directTid.toUpperCase()

    const raw = asString(record.rawOcrText)
    if (raw) return extractTerminalId(raw)
  }

  return null
}

function isRp6(amount: unknown): boolean {
  const normalized = asNumber(amount)
  return normalized !== null && Math.abs(normalized - 6) < 0.0001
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

  return {
    merchantName: asString(rawMerchant.merchantName),
    MID: asString(rawMerchant.MID),
    TID: asString(rawMerchant.TID)?.toUpperCase() ?? null,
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

function collectCardSales(result: JsonObject): ReceiptSale[] {
  const retrieved =
    result.retrievedData && typeof result.retrievedData === 'object'
      ? (result.retrievedData as JsonObject)
      : {}

  if (!Array.isArray(retrieved.receiptPurchase)) return []
  return retrieved.receiptPurchase.filter(
    (entry): entry is ReceiptSale => Boolean(entry && typeof entry === 'object' && !Array.isArray(entry)),
  )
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
  return hasMeaningfulReceiptData(receipt, [
    /^\s*struk\s+void\s+brizzi\s*$/i,
    /^\s*brizzi\s*$/i,
  ])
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
  const keteranganKunjungan = getKeteranganKunjungan(result)
  const hasKeyword = KEYWORD_REGEX.test(keteranganKunjungan)

  const cardSales = collectCardSales(result)
  const qrisReceipts = collectQrisReceipts(result)
  const brizziReceipts = collectBrizziReceipts(result)

  const hasCardTransactions = cardSales.length > 0
  const hasQrisTransactions = qrisReceipts.length > 0
  const hasBrizziTransactions = brizziReceipts.length > 0
  const isQrisOnly = hasQrisTransactions && !hasCardTransactions && !hasBrizziTransactions
  const isBrizziOnly = hasBrizziTransactions && !hasCardTransactions && !hasQrisTransactions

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

  const hasCardSaleRp6 = cardSales.some((entry) => isRp6(entry.amount_transaction))
  const allowedByException = (isQrisOnly || isBrizziOnly) && hasKeyword

  const rule2Passed = hasCardSaleRp6 || allowedByException
  const rule2: ValidationRuleResult = {
    ruleCode: 'R2_CARD_RP6_OR_EXCEPTION',
    title: 'Ada transaksi kartu sale Rp6 (kecuali QRIS-only/Brizzi-only sesuai ketentuan)',
    passed: rule2Passed,
    reason: rule2Passed
      ? hasCardSaleRp6
        ? 'Transaksi kartu sale Rp6 ditemukan.'
        : 'Pengecualian berlaku: transaksi only non-kartu dengan keyword keterangan kunjungan.'
      : 'Tidak ditemukan transaksi kartu sale Rp6 dan syarat pengecualian tidak terpenuhi.',
    evidence: {
      cardAmounts: cardSales.map((entry) => asNumber(entry.amount_transaction)),
      hasCardSaleRp6,
      isQrisOnly,
      isBrizziOnly,
      hasKeyword,
    },
  }

  const transactionDates = collectTransactionDates(cardSales, qrisReceipts, brizziReceipts)
  const currentMonthYear = getCurrentMonthYear('Asia/Jakarta')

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

  const rule3Passed =
    dateChecks.length > 0 && dateChecks.every((entry) => entry.inCurrentMonth)

  const rule3: ValidationRuleResult = {
    ruleCode: 'R3_PERIOD_CURRENT_MONTH',
    title: 'Periode transaksi berada pada bulan berjalan',
    passed: rule3Passed,
    reason: rule3Passed
      ? 'Semua tanggal transaksi berada di bulan berjalan.'
      : 'Ada tanggal transaksi di luar bulan berjalan atau tanggal tidak terbaca.',
    evidence: {
      currentMonth: currentMonthYear.month,
      currentYear: currentMonthYear.year,
      dateChecks,
    },
  }

  const hasCardAndQrisTogether = hasCardTransactions && hasQrisTransactions
  const rule4Passed = hasCardAndQrisTogether
    ? false
    : !hasQrisTransactions || hasKeyword
  const rule4: ValidationRuleResult = {
    ruleCode: 'R4_QRIS_REQUIRES_KEYWORD',
    title:
      'Tidak boleh melampirkan struk QRIS jika ada Sale kartu; QRIS-only wajib keyword',
    passed: rule4Passed,
    reason: rule4Passed
      ? hasCardTransactions
        ? 'Tidak ada QRIS saat transaksi Sale kartu, sesuai ketentuan.'
        : hasQrisTransactions
        ? 'QRIS ada dan keyword ditemukan pada keterangan kunjungan.'
        : 'Tidak ada transaksi QRIS.'
      : hasCardAndQrisTogether
      ? 'Ada Sale kartu dan struk QRIS dilampirkan bersamaan. Lampiran QRIS tidak diperbolehkan pada kondisi ini.'
      : 'Transaksi QRIS ditemukan namun keyword tidak ada pada keterangan kunjungan.',
    evidence: {
      hasCardAndQrisTogether,
      hasCardTransactions,
      hasQrisTransactions,
      hasKeyword,
      keteranganKunjungan,
    },
  }

  const rule5Passed = !isBrizziOnly || hasKeyword
  const rule5: ValidationRuleResult = {
    ruleCode: 'R5_BRIZZI_ONLY_REQUIRES_KEYWORD',
    title: 'Lampiran info saldo Brizzi saja hanya boleh jika ada keyword',
    passed: rule5Passed,
    reason: rule5Passed
      ? isBrizziOnly
        ? 'Brizzi-only disertai keyword keterangan kunjungan.'
        : 'Dokumen bukan kasus Brizzi-only.'
      : 'Brizzi-only tanpa keyword pada keterangan kunjungan.',
    evidence: {
      isBrizziOnly,
      hasKeyword,
      hasCardTransactions,
      hasQrisTransactions,
      hasBrizziTransactions,
      keteranganKunjungan,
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

'use client'

import { FormEvent, useEffect, useMemo, useState } from 'react'
import Image from 'next/image'

type ApiResponse = {
  source: 'upload'
  parseMode?: string
  pageCount: number
  textLength: number
  ocrText?: string
  result: Record<string, unknown>
  validation?: {
    status: 'VALID' | 'TIDAK_VALID'
    score: number
    summary: string
    ruleResults: Array<{
      ruleCode: string
      title: string
      passed: boolean
      reason: string
      evidence: Record<string, unknown>
    }>
  }
}

type PdfConversionResult = {
  imageFiles: File[]
  pageTexts: string[]
}

type BatchResultItem = {
  id: string
  fileName: string
  response?: ApiResponse
  error?: string
  evidencePreviewUrls: string[]
  pageTexts: string[]
}

type ExportRow = {
  no: number
  namaMerchant: string
  tid: string
  tidHeaderMatch: string
  hasCardSaleRp6: string
  periodCurrentMonth: string
  qrisOnly: string
  brizziOnly: string
  valid: string
}

type AuthUser = {
  name: string | null
  email: string | null
  preferredUsername: string | null
}

type AuthSessionResponse = {
  authenticated: boolean
  user?: AuthUser
}

type ProcessTidApiResponse = {
  success?: boolean
  message?: string
  error?: string
  status?: number
  data?: unknown
}

type ValidationRule = NonNullable<
  ApiResponse['validation']
>['ruleResults'][number]

function deriveOcrText(result: Record<string, unknown>): string {
  const directSample = result.rawTextSample
  if (typeof directSample === 'string' && directSample.trim()) {
    return directSample.trim()
  }

  const maybeRetrievedData = result.retrievedData
  if (!maybeRetrievedData || typeof maybeRetrievedData !== 'object') {
    return ''
  }

  const retrievedData = maybeRetrievedData as Record<string, unknown>
  const textParts: string[] = []

  const fromArray = (value: unknown) => {
    if (!Array.isArray(value)) return
    value.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return
      const item = entry as Record<string, unknown>
      const raw = item.rawOcrText
      if (typeof raw === 'string' && raw.trim()) {
        textParts.push(raw.trim())
      }
    })
  }

  fromArray(retrievedData.receiptPurchase)
  fromArray(retrievedData.strukRefundQr)
  fromArray(retrievedData.strukVoidBrizzi)

  return textParts.join('\n\n').trim()
}

const MAX_RENDER_PAGES = 12
const PDF_RENDER_SCALE = 1.4
const MONTH_VALUE_PATTERN = /^(\d{4})-(\d{2})$/

const XLSX_HEADERS = [
  'no',
  'Nama Merchant',
  'TID',
  'TID header sesuai dengan semua Terminal ID struk',
  'Ada transaksi kartu sale Rp6',
  'Periode transaksi berada pada bulan berjalan',
  'Transaksi Qris Only',
  'Brizzi Only',
  'Valid',
] as const

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let crc = i
    for (let j = 0; j < 8; j += 1) {
      crc = (crc & 1) !== 0 ? (0xedb88320 ^ (crc >>> 1)) >>> 0 : crc >>> 1
    }
    table[i] = crc >>> 0
  }
  return table
})()

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Gagal mengubah halaman PDF menjadi image.'))
        return
      }
      resolve(blob)
    }, 'image/png')
  })
}

async function convertPdfToImagesInBrowser(
  file: File,
): Promise<PdfConversionResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  ;(
    pdfjs as unknown as { GlobalWorkerOptions: { workerSrc: string } }
  ).GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url,
  ).toString()
  const pdfBuffer = await file.arrayBuffer()

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
  } as unknown as Parameters<typeof pdfjs.getDocument>[0])

  const pdfDocument = await loadingTask.promise
  const pageCount = Math.min(pdfDocument.numPages, MAX_RENDER_PAGES)
  const imageFiles: File[] = []
  const pageTexts: string[] = []

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = await pdfDocument.getPage(pageNumber)
    const textContent = await page.getTextContent()
    const pageText = textContent.items
      .map((item) => {
        const candidate = item as { str?: unknown }
        return typeof candidate.str === 'string' ? candidate.str : ''
      })
      .filter(Boolean)
      .join(' ')
    pageTexts.push(pageText)

    const viewport = page.getViewport({ scale: PDF_RENDER_SCALE })

    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)

    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Gagal membuat canvas context di browser.')
    }

    await page.render({
      canvas,
      canvasContext: context,
      viewport,
    }).promise

    const blob = await canvasToPngBlob(canvas)
    const imageFile = new File([blob], `page-${pageNumber}.png`, {
      type: 'image/png',
    })

    imageFiles.push(imageFile)
    page.cleanup()
  }

  await loadingTask.destroy()
  return { imageFiles, pageTexts }
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .flatMap((entry) => toStringArray(entry))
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

  return []
}

function buildRuleKeywords(
  ruleCode: string,
  evidence: Record<string, unknown>,
): string[] {
  const baseKeywordsByRule: Record<string, string[]> = {
    R1_TID_MATCH: ['terminal id', 'tid', 'data merchant'],
    R2_CARD_RP6_OR_EXCEPTION: ['sale', 'amount', 'qris', 'brizzi', 'rp6', '6'],
    R3_PERIOD_CURRENT_MONTH: ['date', 'tanggal', 'sale', 'time'],
    R4_QRIS_REQUIRES_KEYWORD: [
      'qris',
      'jarak jauh',
      'remote',
      'online',
      'keterangan',
    ],
    R5_BRIZZI_ONLY_REQUIRES_KEYWORD: [
      'brizzi',
      'saldo',
      'jarak jauh',
      'remote',
      'online',
    ],
  }

  const keywords = [...(baseKeywordsByRule[ruleCode] || [])]

  Object.entries(evidence).forEach(([key, value]) => {
    if (key === 'dateChecks' && Array.isArray(value)) {
      value.forEach((entry) => {
        if (entry && typeof entry === 'object') {
          const rawDate = (entry as { raw?: unknown }).raw
          keywords.push(...toStringArray(rawDate))
        }
      })
      return
    }

    keywords.push(...toStringArray(value))
  })

  return [...new Set(keywords.map((item) => item.toLowerCase()))]
}

function selectEvidencePageIndexes(
  ruleCode: string,
  evidence: Record<string, unknown>,
  pageTexts: string[],
  maxPages = 2,
): number[] {
  if (!pageTexts.length) return []

  const keywords = buildRuleKeywords(ruleCode, evidence).filter(
    (item) => item.length >= 2,
  )
  if (!keywords.length) {
    return [0]
  }

  const scored = pageTexts.map((pageText, index) => {
    const normalized = pageText.toLowerCase()
    const score = keywords.reduce((total, keyword) => {
      return normalized.includes(keyword) ? total + 1 : total
    }, 0)
    return { index, score }
  })

  const matched = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPages)
    .map((item) => item.index)

  if (matched.length) return matched
  return [0]
}

function revokePreviewUrls(batchResults: BatchResultItem[]): void {
  batchResults.forEach((item) => {
    item.evidencePreviewUrls.forEach((url) => URL.revokeObjectURL(url))
  })
}

function toYesNo(value: boolean): string {
  return value ? 'Ya' : 'Tidak'
}

function getRuleByCode(response: ApiResponse | undefined, ruleCode: string) {
  return response?.validation?.ruleResults.find(
    (rule) => rule.ruleCode === ruleCode,
  )
}

function isNeedManualChecking(rule: ValidationRule | undefined): boolean {
  if (!rule || rule.ruleCode !== 'R3_PERIOD_CURRENT_MONTH') return false
  const reason = (rule.reason || '').toLowerCase()
  if (reason.includes('perlu pengecekan manual')) return true

  const similarityChecks = (rule.evidence as Record<string, unknown>)
    ?.similarityChecks
  if (!Array.isArray(similarityChecks)) return false

  return similarityChecks.some((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const similarityPercent = Number(
      (entry as Record<string, unknown>).similarityPercent,
    )
    return (
      Number.isFinite(similarityPercent) &&
      similarityPercent > 50 &&
      similarityPercent < 100
    )
  })
}

function readFirstText(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || null
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      const text = readFirstText(entry)
      if (text) return text
    }
  }

  return null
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

  const dataMerchantIndex = lines.findIndex((line) =>
    dataMerchantLabelPattern.test(line),
  )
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
    const dataMerchantInlineMatch = line.match(
      /^da\w{1,4}\s+merchant\b\s*[:\-]?\s*(.+)$/i,
    )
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
        if (
          /^(?:mid|tid|alamat|new\s+edc|old\s+edc|jenis\s+edc|merk\/type\s+edc)\b/i.test(
            nextLine,
          )
        ) {
          break
        }
        const candidate = cleanupMerchantName(nextLine)
        if (candidate) return candidate
      }
    }
  }

  return null
}

function getCleanMerchantCandidate(value: unknown): string | null {
  const first = readFirstText(value)
  if (!first) return null
  return cleanupMerchantName(first)
}

function getMerchantName(
  response: ApiResponse | undefined,
  pageTexts: string[] = [],
): string {
  const result = response?.result
  const pageTextBlob = pageTexts.join('\n')

  if (!result || typeof result !== 'object') {
    const fallbackFromPageText =
      extractMerchantFromDataMerchantTable(pageTextBlob)
    return fallbackFromPageText || '-'
  }

  const sourceTexts = [
    response?.ocrText,
    (result as Record<string, unknown>).rawTextSample,
    deriveOcrText(result),
  ]
  if (pageTextBlob.trim()) {
    sourceTexts.push(pageTextBlob)
  }
  for (const source of sourceTexts) {
    if (typeof source !== 'string' || !source.trim()) continue
    const fromDataMerchantTable = extractMerchantFromDataMerchantTable(source)
    if (fromDataMerchantTable) return fromDataMerchantTable
  }

  const retrievedData = (result as Record<string, unknown>).retrievedData
  if (retrievedData && typeof retrievedData === 'object') {
    const dataMerchant = (retrievedData as Record<string, unknown>).dataMerchant
    if (dataMerchant && typeof dataMerchant === 'object') {
      const fromDataMerchant = getCleanMerchantCandidate(
        (dataMerchant as Record<string, unknown>).merchantName,
      )
      if (fromDataMerchant) return fromDataMerchant
    }
  }

  const lkmFields = (result as Record<string, unknown>).lkmFields
  if (lkmFields && typeof lkmFields === 'object') {
    const fieldKeys = [
      'nama_merchant',
      'namamerchant',
      'merchant_name',
      'merchant',
    ]

    for (const key of fieldKeys) {
      const candidate = getCleanMerchantCandidate(
        (lkmFields as Record<string, unknown>)[key],
      )
      if (candidate) return candidate
    }
  }

  const labelPairs = (result as Record<string, unknown>).lkmLabelPairs
  if (Array.isArray(labelPairs)) {
    for (const pair of labelPairs) {
      if (!pair || typeof pair !== 'object') continue
      const label = readFirstText(
        (pair as Record<string, unknown>).label,
      )?.toLowerCase()
      if (label === 'nama merchant') {
        const value = getCleanMerchantCandidate(
          (pair as Record<string, unknown>).value,
        )
        if (value) return value
      }
    }
  }

  return '-'
}

function getExportTid(response: ApiResponse | undefined): string {
  const rule1 = getRuleByCode(response, 'R1_TID_MATCH')
  const evidence = rule1?.evidence
  if (evidence && typeof evidence === 'object') {
    const fromRule = readFirstText(
      (evidence as Record<string, unknown>).headerTid,
    )
    if (fromRule) return fromRule
  }

  const result = response?.result
  if (!result || typeof result !== 'object') return '-'

  const retrievedData = (result as Record<string, unknown>).retrievedData
  if (retrievedData && typeof retrievedData === 'object') {
    const dataMerchant = (retrievedData as Record<string, unknown>).dataMerchant
    if (dataMerchant && typeof dataMerchant === 'object') {
      const fromDataMerchant = readFirstText(
        (dataMerchant as Record<string, unknown>).TID,
      )
      if (fromDataMerchant) return fromDataMerchant
    }
  }

  const lkmFields = (result as Record<string, unknown>).lkmFields
  if (lkmFields && typeof lkmFields === 'object') {
    const tidKeys = ['tid', 'terminal_id', 'terminalid']
    for (const key of tidKeys) {
      const candidate = readFirstText(
        (lkmFields as Record<string, unknown>)[key],
      )
      if (candidate) return candidate
    }
  }

  return '-'
}

function buildExportRows(batchResults: BatchResultItem[]): ExportRow[] {
  return batchResults.map((item, index) => {
    const response = item.response
    const rule1 = getRuleByCode(response, 'R1_TID_MATCH')
    const rule2 = getRuleByCode(response, 'R2_CARD_RP6_OR_EXCEPTION')
    const rule3 = getRuleByCode(response, 'R3_PERIOD_CURRENT_MONTH')
    const rule4 = getRuleByCode(response, 'R4_QRIS_REQUIRES_KEYWORD')
    const rule5 = getRuleByCode(response, 'R5_BRIZZI_ONLY_REQUIRES_KEYWORD')

    const score = response?.validation?.score ?? 0
    const isValidByScore = score === 100
    const isManualChecking = isNeedManualChecking(rule3)

    return {
      no: index + 1,
      namaMerchant: getMerchantName(response, item.pageTexts),
      tid: getExportTid(response),
      tidHeaderMatch: toYesNo(Boolean(rule1?.passed)),
      hasCardSaleRp6: toYesNo(Boolean(rule2?.passed)),
      periodCurrentMonth: toYesNo(Boolean(rule3?.passed)),
      qrisOnly: toYesNo(Boolean(rule4?.passed)),
      brizziOnly: toYesNo(Boolean(rule5?.passed)),
      valid: isManualChecking
        ? 'need manual checking'
        : isValidByScore
          ? 'valid'
          : 'tidak valid',
    }
  })
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function toColumnName(columnIndex: number): string {
  let index = columnIndex
  let label = ''

  while (index > 0) {
    const remainder = (index - 1) % 26
    label = String.fromCharCode(65 + remainder) + label
    index = Math.floor((index - 1) / 26)
  }

  return label
}

function buildSheetXml(rows: ExportRow[]): string {
  const dataRows: Array<Array<string | number>> = [
    [...XLSX_HEADERS],
    ...rows.map((row) => [
      row.no,
      row.namaMerchant,
      row.tid,
      row.tidHeaderMatch,
      row.hasCardSaleRp6,
      row.periodCurrentMonth,
      row.qrisOnly,
      row.brizziOnly,
      row.valid,
    ]),
  ]

  const rowXml = dataRows
    .map((rowValues, rowIndex) => {
      const cells = rowValues
        .map((value, columnIndex) => {
          const cellRef = `${toColumnName(columnIndex + 1)}${rowIndex + 1}`

          if (typeof value === 'number') {
            return `<c r="${cellRef}"><v>${value}</v></c>`
          }

          return `<c r="${cellRef}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`
        })
        .join('')

      return `<row r="${rowIndex + 1}">${cells}</row>`
    })
    .join('')

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetData>${rowXml}</sheetData>
</worksheet>`
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i += 1) {
    const tableIndex = (crc ^ data[i]) & 0xff
    crc = (crc >>> 8) ^ CRC32_TABLE[tableIndex]
  }
  return (crc ^ 0xffffffff) >>> 0
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const merged = new Uint8Array(totalLength)
  let offset = 0

  chunks.forEach((chunk) => {
    merged.set(chunk, offset)
    offset += chunk.length
  })

  return merged
}

function buildZip(
  entries: Array<{ name: string; data: Uint8Array }>,
): Uint8Array {
  const encoder = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let currentOffset = 0

  entries.forEach((entry) => {
    const fileNameBytes = encoder.encode(entry.name)
    const fileData = entry.data
    const fileCrc = crc32(fileData)

    const localHeader = new Uint8Array(30 + fileNameBytes.length)
    const localView = new DataView(localHeader.buffer)
    localView.setUint32(0, 0x04034b50, true)
    localView.setUint16(4, 20, true)
    localView.setUint16(6, 0, true)
    localView.setUint16(8, 0, true)
    localView.setUint16(10, 0, true)
    localView.setUint16(12, 0, true)
    localView.setUint32(14, fileCrc, true)
    localView.setUint32(18, fileData.length, true)
    localView.setUint32(22, fileData.length, true)
    localView.setUint16(26, fileNameBytes.length, true)
    localView.setUint16(28, 0, true)
    localHeader.set(fileNameBytes, 30)

    localParts.push(localHeader, fileData)

    const centralHeader = new Uint8Array(46 + fileNameBytes.length)
    const centralView = new DataView(centralHeader.buffer)
    centralView.setUint32(0, 0x02014b50, true)
    centralView.setUint16(4, 20, true)
    centralView.setUint16(6, 20, true)
    centralView.setUint16(8, 0, true)
    centralView.setUint16(10, 0, true)
    centralView.setUint16(12, 0, true)
    centralView.setUint16(14, 0, true)
    centralView.setUint32(16, fileCrc, true)
    centralView.setUint32(20, fileData.length, true)
    centralView.setUint32(24, fileData.length, true)
    centralView.setUint16(28, fileNameBytes.length, true)
    centralView.setUint16(30, 0, true)
    centralView.setUint16(32, 0, true)
    centralView.setUint16(34, 0, true)
    centralView.setUint16(36, 0, true)
    centralView.setUint32(38, 0, true)
    centralView.setUint32(42, currentOffset, true)
    centralHeader.set(fileNameBytes, 46)

    centralParts.push(centralHeader)
    currentOffset += localHeader.length + fileData.length
  })

  const centralDirectory = concatUint8Arrays(centralParts)
  const localDirectory = concatUint8Arrays(localParts)

  const endOfCentralDirectory = new Uint8Array(22)
  const endView = new DataView(endOfCentralDirectory.buffer)
  endView.setUint32(0, 0x06054b50, true)
  endView.setUint16(4, 0, true)
  endView.setUint16(6, 0, true)
  endView.setUint16(8, entries.length, true)
  endView.setUint16(10, entries.length, true)
  endView.setUint32(12, centralDirectory.length, true)
  endView.setUint32(16, localDirectory.length, true)
  endView.setUint16(20, 0, true)

  return concatUint8Arrays([
    localDirectory,
    centralDirectory,
    endOfCentralDirectory,
  ])
}

function createXlsxBlob(rows: ExportRow[]): Blob {
  const encoder = new TextEncoder()
  const sheetXml = buildSheetXml(rows)

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="LKM Validasi" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`

  const zip = buildZip([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
    { name: '_rels/.rels', data: encoder.encode(rootRelsXml) },
    { name: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: encoder.encode(workbookRelsXml),
    },
    { name: 'xl/worksheets/sheet1.xml', data: encoder.encode(sheetXml) },
  ])
  const zipBuffer = zip.buffer.slice(
    zip.byteOffset,
    zip.byteOffset + zip.byteLength,
  ) as ArrayBuffer

  return new Blob([zipBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
}

function createExportFileName(): string {
  const now = new Date()
  const parts = [
    now.getFullYear().toString().padStart(4, '0'),
    (now.getMonth() + 1).toString().padStart(2, '0'),
    now.getDate().toString().padStart(2, '0'),
    now.getHours().toString().padStart(2, '0'),
    now.getMinutes().toString().padStart(2, '0'),
    now.getSeconds().toString().padStart(2, '0'),
  ]

  return `lkm-validation-${parts.join('')}.xlsx`
}

function createCurrentMonthValue(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = (now.getMonth() + 1).toString().padStart(2, '0')
  return `${year}-${month}`
}

function parseTidInput(rawValue: string): string[] {
  return rawValue
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
}

function parseMonthValue(
  rawValue: string,
): { year: number; month: number } | null {
  const match = rawValue.match(MONTH_VALUE_PATTERN)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])

  if (!Number.isInteger(year) || year < 1900 || year > 3000) return null
  if (!Number.isInteger(month) || month < 1 || month > 12) return null

  return { year, month }
}

function downloadXlsx(rows: ExportRow[]): void {
  const blob = createXlsxBlob(rows)
  const blobUrl = URL.createObjectURL(blob)

  const link = document.createElement('a')
  link.href = blobUrl
  link.download = createExportFileName()
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)

  URL.revokeObjectURL(blobUrl)
}

export default function Home() {
  const [authReady, setAuthReady] = useState(false)
  const [authUser, setAuthUser] = useState<AuthUser | null>(null)
  const [files, setFiles] = useState<File[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tidInput, setTidInput] = useState('')
  const [tidPeriod, setTidPeriod] = useState(createCurrentMonthValue)
  const [tidLoading, setTidLoading] = useState(false)
  const [tidError, setTidError] = useState('')
  const [tidMessage, setTidMessage] = useState('')
  const [tidResponsePreview, setTidResponsePreview] = useState('')
  const [batchResults, setBatchResults] = useState<BatchResultItem[]>([])
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null)
  const [progress, setProgress] = useState({ processed: 0, total: 0 })

  useEffect(() => {
    return () => {
      revokePreviewUrls(batchResults)
    }
  }, [batchResults])

  useEffect(() => {
    let mounted = true

    const validateSession = async () => {
      try {
        const response = await fetch('/api/auth/session', { cache: 'no-store' })
        if (!mounted) return

        if (!response.ok) {
          window.location.href = '/login'
          return
        }

        const body = (await response.json()) as AuthSessionResponse
        if (!body.authenticated) {
          window.location.href = '/login'
          return
        }

        setAuthUser(body.user || null)
      } catch {
        if (mounted) window.location.href = '/login'
      } finally {
        if (mounted) setAuthReady(true)
      }
    }

    validateSession()

    return () => {
      mounted = false
    }
  }, [])

  const selectedResult = useMemo(() => {
    const byId = batchResults.find((item) => item.id === selectedResultId)
    if (byId?.response) return byId
    return batchResults.find((item) => Boolean(item.response))
  }, [batchResults, selectedResultId])

  const selectedData = selectedResult?.response ?? null
  const selectedPageTexts = selectedResult?.pageTexts ?? []
  const selectedEvidencePreviewUrls = selectedResult?.evidencePreviewUrls ?? []
  const selectedHasManualChecking =
    selectedData?.validation?.ruleResults?.some((rule) =>
      isNeedManualChecking(rule),
    ) ?? false

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    if (!files.length) {
      setError('Pilih minimal 1 file PDF dulu.')
      return
    }

    try {
      setLoading(true)
      setError('')
      setSelectedResultId(null)
      setProgress({ processed: 0, total: files.length })

      setBatchResults((previous) => {
        revokePreviewUrls(previous)
        return []
      })

      const nextResults: BatchResultItem[] = []

      for (let index = 0; index < files.length; index += 1) {
        const file = files[index]
        const id = `${file.name}-${file.size}-${file.lastModified}-${index}`

        try {
          const { imageFiles, pageTexts } =
            await convertPdfToImagesInBrowser(file)
          const evidencePreviewUrls = imageFiles.map((imageFile) =>
            URL.createObjectURL(imageFile),
          )

          const formData = new FormData()
          imageFiles.forEach((imageFile) => {
            formData.append('receiptImages', imageFile)
          })

          const response = await fetch('/api/parse-pdf', {
            method: 'POST',
            body: formData,
          })

          const body = (await response.json()) as ApiResponse & {
            error?: string
          }
          if (!response.ok) {
            if (response.status === 401) {
              window.location.href = '/login'
              return
            }
            throw new Error(body.error || 'Gagal memproses PDF.')
          }

          nextResults.push({
            id,
            fileName: file.name,
            response: body,
            evidencePreviewUrls,
            pageTexts,
          })

          if (!selectedResultId) {
            setSelectedResultId(id)
          }
        } catch (err) {
          nextResults.push({
            id,
            fileName: file.name,
            error: err instanceof Error ? err.message : 'Terjadi kesalahan.',
            evidencePreviewUrls: [],
            pageTexts: [],
          })
        }

        setBatchResults([...nextResults])
        setProgress({ processed: index + 1, total: files.length })
      }

      const firstValidResult = nextResults.find((item) =>
        Boolean(item.response),
      )
      if (firstValidResult) {
        setSelectedResultId(firstValidResult.id)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Terjadi kesalahan.')
    } finally {
      setLoading(false)
    }
  }

  const onDownloadXlsx = () => {
    if (!batchResults.length) {
      setError('Belum ada hasil batch untuk diunduh.')
      return
    }

    const rows = buildExportRows(batchResults)
    downloadXlsx(rows)
  }

  const onProcessTid = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    const tids = parseTidInput(tidInput)
    if (!tids.length) {
      setTidError('Isi minimal 1 TID. Untuk batch, pisahkan dengan koma (,).')
      setTidMessage('')
      return
    }

    const parsedPeriod = parseMonthValue(tidPeriod)
    if (!parsedPeriod) {
      setTidError('Periode bulan/tahun tidak valid.')
      setTidMessage('')
      return
    }

    try {
      setTidLoading(true)
      setTidError('')
      setTidMessage('')
      setTidResponsePreview('')

      const response = await fetch('/api/process-tid', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tids,
          month: parsedPeriod.month,
          year: parsedPeriod.year,
        }),
      })

      const body = (await response.json()) as ProcessTidApiResponse
      if (!response.ok) {
        if (response.status === 401) {
          window.location.href = '/login'
          return
        }
        throw new Error(body.error || 'Gagal mengirim data TID ke webhook.')
      }

      setTidMessage(body.message || 'Data TID berhasil dikirim ke webhook.')
      if (typeof body.data === 'string') {
        setTidResponsePreview(body.data)
      } else if (body.data != null) {
        setTidResponsePreview(JSON.stringify(body.data, null, 2))
      }
    } catch (err) {
      setTidError(err instanceof Error ? err.message : 'Terjadi kesalahan.')
    } finally {
      setTidLoading(false)
    }
  }

  const exportRows = useMemo(
    () => buildExportRows(batchResults),
    [batchResults],
  )
  const progressPercent = useMemo(() => {
    if (progress.total <= 0) return 0
    const ratio = progress.processed / progress.total
    return Math.max(0, Math.min(100, Math.round(ratio * 100)))
  }, [progress.processed, progress.total])

  if (!authReady) {
    return (
      <div className='min-h-screen bg-slate-100 px-4 py-10'>
        <main className='mx-auto w-full max-w-5xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm'>
          <p className='text-sm text-slate-600'>Memeriksa sesi login...</p>
        </main>
      </div>
    )
  }

  return (
    <div className='min-h-screen bg-slate-100 py-10'>
      <main className='mx-auto flex w-full max-w-5xl flex-col gap-6 px-4'>
        <section className='rounded-2xl border border-slate-200 bg-white p-6 shadow-sm'>
          <div className='flex flex-wrap items-start justify-between gap-3'>
            <h1 className='text-2xl font-bold text-slate-900'>
              PDF OCR LKM Validator
            </h1>
            <div className='flex items-center gap-2'>
              <span className='rounded-full border border-slate-300 bg-slate-50 px-3 py-1 text-xs text-slate-700'>
                {authUser?.name ||
                  authUser?.preferredUsername ||
                  authUser?.email ||
                  'User'}
              </span>
              <a
                href='/api/auth/logout'
                className='rounded-md bg-slate-800 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-900'
              >
                Logout
              </a>
            </div>
          </div>
          <p className='mt-2 text-sm text-slate-600'>
            Batch PDF akan diubah jadi image di browser, lalu image diproses OCR
            Google Vision untuk menghasilkan data terstruktur dan validasi LKM.
          </p>
          <div className='mt-5 rounded-xl border border-cyan-200 bg-cyan-50 p-4'>
            <p className='text-sm text-cyan-900'>
              OCR dijalankan di server menggunakan service account Google
              Vision.
            </p>
          </div>
        </section>

        <form
          onSubmit={onSubmit}
          className='rounded-2xl border border-slate-200 bg-white p-6 shadow-sm'
        >
          <h2 className='text-lg font-semibold text-slate-900'>
            Input PDF (Batch)
          </h2>

          <div className='mt-4'>
            <input
              type='file'
              accept='application/pdf'
              multiple
              onChange={(event) =>
                setFiles(Array.from(event.target.files || []))
              }
              className='w-full rounded-lg border border-slate-300 p-2 text-sm'
            />
            <p className='mt-2 text-xs text-slate-500'>
              Maksimal {MAX_RENDER_PAGES} halaman pertama per PDF akan dirender
              menjadi image.
            </p>
            <p className='mt-1 text-xs text-slate-500'>
              Jumlah file terpilih:{' '}
              <span className='font-semibold'>{files.length}</span>
            </p>
          </div>

          <div className='mt-5 flex flex-wrap gap-3'>
            <button
              type='submit'
              disabled={loading}
              className='rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60'
            >
              {loading
                ? `Proses batch... (${progress.processed}/${progress.total})`
                : 'Proses OCR & Validasi'}
            </button>
            <button
              type='button'
              onClick={onDownloadXlsx}
              disabled={!exportRows.length || loading}
              className='rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60'
            >
              Download .xlsx
            </button>
          </div>

          {loading ? (
            <div className='mt-4 space-y-2'>
              <div className='flex items-center justify-between text-xs text-slate-600'>
                <span>Progress konversi</span>
                <span>
                  {progress.processed}/{progress.total} ({progressPercent}%)
                </span>
              </div>
              <div className='h-2 w-full overflow-hidden rounded-full bg-slate-200'>
                <div
                  className='h-full rounded-full bg-blue-600 transition-all duration-300'
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          ) : null}

          {error ? <p className='mt-4 text-sm text-red-600'>{error}</p> : null}
        </form>

        <form
          onSubmit={onProcessTid}
          className='rounded-2xl border border-slate-200 bg-white p-6 shadow-sm'
        >
          <h2 className='text-lg font-semibold text-slate-900'>
            Input TID (Batch)
          </h2>

          <div className='mt-4 space-y-4'>
            <div>
              <label
                htmlFor='tid-input'
                className='mb-1 block text-sm font-medium text-slate-800'
              >
                TID (pisahkan dengan koma)
              </label>
              <textarea
                id='tid-input'
                value={tidInput}
                onChange={(event) => setTidInput(event.target.value)}
                placeholder='Contoh: 12345678, 87654321, TID001'
                rows={3}
                className='w-full rounded-lg border border-slate-300 p-2 text-sm'
              />
            </div>

            <div className='max-w-xs'>
              <label
                htmlFor='tid-period'
                className='mb-1 block text-sm font-medium text-slate-800'
              >
                Periode (bulan & tahun)
              </label>
              <input
                id='tid-period'
                type='month'
                value={tidPeriod}
                onChange={(event) => setTidPeriod(event.target.value)}
                className='w-full rounded-lg border border-slate-300 p-2 text-sm'
              />
              <p className='mt-1 text-xs text-slate-500'>
                Default periode: bulan dan tahun saat ini.
              </p>
            </div>
          </div>

          <div className='mt-5'>
            <button
              type='submit'
              disabled={tidLoading}
              className='rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60'
            >
              {tidLoading ? 'Memproses TID...' : 'Proses TID'}
            </button>
          </div>

          {tidError ? (
            <p className='mt-4 text-sm text-red-600'>{tidError}</p>
          ) : null}
          {tidMessage ? (
            <p className='mt-4 text-sm text-emerald-700'>{tidMessage}</p>
          ) : null}
          {tidResponsePreview ? (
            <pre className='mt-3 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700'>
              {tidResponsePreview}
            </pre>
          ) : null}
        </form>

        <section className='rounded-2xl border border-slate-200 bg-white p-6 shadow-sm'>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <h2 className='text-lg font-semibold text-slate-900'>
              Ringkasan Batch
            </h2>
            <span className='text-sm text-slate-600'>
              Total hasil: {batchResults.length}
            </span>
          </div>

          {!batchResults.length ? (
            <p className='mt-3 text-sm text-slate-500'>
              Belum ada hasil batch. Jalankan proses OCR untuk melihat
              ringkasan.
            </p>
          ) : (
            <div className='mt-4 overflow-x-auto rounded-xl border border-slate-200'>
              <table className='min-w-full text-sm'>
                <thead className='bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500'>
                  <tr>
                    <th className='px-3 py-2'>No</th>
                    <th className='px-3 py-2'>File</th>
                    <th className='px-3 py-2'>Nama Merchant</th>
                    <th className='px-3 py-2'>Valid</th>
                    <th className='px-3 py-2'>Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {batchResults.map((item, index) => {
                    const row = exportRows[index]
                    const isSelected = item.id === selectedResult?.id
                    const validLabel = (
                      row?.valid || 'tidak valid'
                    ).toLowerCase()
                    const validClassName = validLabel.includes('manual')
                      ? 'text-amber-700'
                      : validLabel === 'valid'
                        ? 'text-emerald-700'
                        : 'text-red-700'

                    return (
                      <tr
                        key={item.id}
                        className={isSelected ? 'bg-blue-50' : 'bg-white'}
                      >
                        <td className='border-t border-slate-200 px-3 py-2'>
                          {index + 1}
                        </td>
                        <td className='border-t border-slate-200 px-3 py-2'>
                          {item.fileName}
                        </td>
                        <td className='border-t border-slate-200 px-3 py-2'>
                          {row?.namaMerchant || '-'}
                        </td>
                        <td
                          className={`border-t border-slate-200 px-3 py-2 font-medium ${validClassName}`}
                        >
                          {row?.valid || 'tidak valid'}
                        </td>
                        <td className='border-t border-slate-200 px-3 py-2'>
                          {item.response ? (
                            <button
                              type='button'
                              onClick={() => setSelectedResultId(item.id)}
                              className='rounded-md bg-slate-800 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-900'
                            >
                              Lihat detail
                            </button>
                          ) : (
                            <span className='text-xs text-red-600'>
                              {item.error || 'Gagal'}
                            </span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className='rounded-2xl border border-slate-200 bg-white p-6 shadow-sm'>
          <h2 className='text-lg font-semibold text-slate-900'>
            Hasil Validasi LKM (Detail)
          </h2>

          {!selectedData?.validation ? (
            <p className='mt-3 text-sm text-slate-500'>
              Belum ada detail validasi. Pilih file yang sukses diproses pada
              ringkasan batch.
            </p>
          ) : (
            <>
              <div className='mt-3 flex flex-wrap items-center gap-3'>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    selectedHasManualChecking
                      ? 'bg-amber-100 text-amber-800'
                      : selectedData.validation.status === 'VALID'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-red-100 text-red-700'
                  }`}
                >
                  {selectedHasManualChecking
                    ? 'NEED MANUAL CHECKING'
                    : selectedData.validation.status}
                </span>
                <span className='text-sm text-slate-700'>
                  Skor:{' '}
                  <span className='font-semibold'>
                    {selectedData.validation.score}
                  </span>
                  /100
                </span>
              </div>

              <p className='mt-3 text-sm text-slate-600'>
                {selectedData.validation.summary}
              </p>

              <div className='mt-4 space-y-3'>
                {selectedData.validation.ruleResults.map((rule) => (
                  <div
                    key={rule.ruleCode}
                    className='rounded-xl border border-slate-200 p-3'
                  >
                    {(() => {
                      const isManualChecking = isNeedManualChecking(rule)
                      const badgeClass = rule.passed
                        ? 'bg-emerald-100 text-emerald-800'
                        : isManualChecking
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-red-100 text-red-700'
                      const badgeText = rule.passed
                        ? 'PASS'
                        : isManualChecking
                          ? 'NEED MANUAL CHECKING'
                          : 'FAIL'

                      return (
                        <>
                          <div className='flex flex-wrap items-center gap-2'>
                            <span className='text-xs font-medium text-slate-500'>
                              {rule.ruleCode}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs font-semibold ${badgeClass}`}
                            >
                              {badgeText}
                            </span>
                          </div>
                          <p className='mt-2 text-sm font-medium text-slate-900'>
                            {rule.title}
                          </p>
                          <p className='mt-1 text-sm text-slate-600'>
                            {rule.reason}
                          </p>
                        </>
                      )
                    })()}
                    {!rule.passed && selectedEvidencePreviewUrls.length ? (
                      <div className='mt-3 rounded-lg border border-slate-200 bg-slate-50 p-2'>
                        <p className='mb-2 text-xs font-medium text-slate-600'>
                          Evidence image spesifik (berdasarkan rule + konten
                          halaman)
                        </p>
                        <div className='grid gap-2 md:grid-cols-2'>
                          {selectEvidencePageIndexes(
                            rule.ruleCode,
                            rule.evidence || {},
                            selectedPageTexts,
                            2,
                          )
                            .map((pageIndex) => ({
                              pageIndex,
                              url: selectedEvidencePreviewUrls[pageIndex],
                            }))
                            .filter((entry) => Boolean(entry.url))
                            .map((entry) => (
                              <div key={`${rule.ruleCode}-${entry.pageIndex}`}>
                                <p className='mb-1 text-[11px] text-slate-500'>
                                  Halaman {entry.pageIndex + 1}
                                </p>
                                <Image
                                  src={entry.url as string}
                                  alt={`Evidence ${rule.ruleCode} halaman ${entry.pageIndex + 1}`}
                                  width={1200}
                                  height={800}
                                  unoptimized
                                  className='max-h-72 w-full rounded-md object-contain'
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

        <section className='rounded-2xl border border-slate-200 bg-white p-6 shadow-sm'>
          <h2 className='text-lg font-semibold text-slate-900'>
            Hasil OCR (Teks)
          </h2>

          {!selectedData ? (
            <p className='mt-3 text-sm text-slate-500'>
              Belum ada hasil. Jalankan proses OCR untuk melihat teks OCR.
            </p>
          ) : (
            <pre className='mt-3 max-h-[500px] overflow-auto whitespace-pre-wrap rounded-xl bg-slate-950 p-4 text-xs text-slate-100'>
              {selectedData.ocrText ||
                deriveOcrText(selectedData.result) ||
                'Teks OCR tidak tersedia pada output.'}
            </pre>
          )}
        </section>
      </main>
    </div>
  )
}

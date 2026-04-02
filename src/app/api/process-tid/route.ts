import { NextRequest, NextResponse } from 'next/server'
import { getSessionFromRequest } from '@/lib/auth-session'

const DEFAULT_TID_WEBHOOK_URL = 'https://iowa.unit-rai.com/webhook/c808eca6-fa07-4aee-8be5-93c6b8c85a84'
const WEBHOOK_TIMEOUT_MS = 30_000

function toTidList(value: unknown): string[] {
  if (!Array.isArray(value)) return []

  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
}

function toMonthYear(monthValue: unknown, yearValue: unknown): { month: number; year: number } | null {
  const month = Number(monthValue)
  const year = Number(yearValue)

  if (!Number.isInteger(month) || month < 1 || month > 12) return null
  if (!Number.isInteger(year) || year < 1900 || year > 3000) return null

  return { month, year }
}

async function parseWebhookBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') || ''
  if (contentType.toLowerCase().includes('application/json')) {
    try {
      return await response.json()
    } catch {
      return null
    }
  }

  try {
    const rawText = await response.text()
    return rawText.trim() ? rawText : null
  } catch {
    return null
  }
}

async function sendTidToWebhook(
  webhookUrl: string,
  payload: { date: string; tid: string },
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS)

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
      cache: 'no-store',
    })

    return {
      ok: response.ok,
      status: response.status,
      body: await parseWebhookBody(response),
    }
  } finally {
    clearTimeout(timeoutId)
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = getSessionFromRequest(request)
    if (!session) {
      return NextResponse.json({ error: 'Sesi login tidak valid. Silakan login ulang.' }, { status: 401 })
    }

    const body = (await request.json()) as {
      tids?: unknown
      month?: unknown
      year?: unknown
    }

    const tids = toTidList(body.tids)
    if (!tids.length) {
      return NextResponse.json({ error: 'TID wajib diisi minimal 1 data.' }, { status: 400 })
    }

    const monthYear = toMonthYear(body.month, body.year)
    if (!monthYear) {
      return NextResponse.json({ error: 'Bulan/tahun tidak valid.' }, { status: 400 })
    }

    const date = `${String(monthYear.month).padStart(2, '0')}-${monthYear.year}`
    const webhookUrl = process.env.TID_PROCESS_WEBHOOK_URL?.trim() || DEFAULT_TID_WEBHOOK_URL

    const results = await Promise.all(
      tids.map(async (tid) => {
        const webhookResult = await sendTidToWebhook(webhookUrl, { date, tid })
        return {
          tid,
          date,
          ok: webhookResult.ok,
          status: webhookResult.status,
          data: webhookResult.body,
        }
      }),
    )

    const hasFailed = results.some((item) => !item.ok)
    if (hasFailed) {
      return NextResponse.json(
        {
          error: 'Sebagian data TID gagal dikirim ke webhook.',
          date,
          results,
        },
        { status: 502 },
      )
    }

    return NextResponse.json({
      success: true,
      message: `Berhasil kirim ${tids.length} TID untuk periode ${date}.`,
      date,
      results,
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return NextResponse.json({ error: 'Timeout saat menghubungi webhook.' }, { status: 504 })
    }

    return NextResponse.json({ error: 'Terjadi kesalahan saat memproses TID.' }, { status: 500 })
  }
}

import { NextRequest, NextResponse } from 'next/server'
import {
  AUTH_SESSION_COOKIE,
  AUTH_STATE_COOKIE,
  buildKeycloakEndpoints,
  decodeJwtPayload,
  encodeSession,
  getKeycloakConfig,
  resolveAppOrigin,
  SessionUser,
} from '@/lib/auth-session'

export const runtime = 'nodejs'

type TokenResponse = {
  access_token?: string
  id_token?: string
  expires_in?: number
}

async function fetchUserInfo(
  userinfoEndpoint: string,
  accessToken: string,
): Promise<SessionUser | null> {
  try {
    const response = await fetch(userinfoEndpoint, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      cache: 'no-store',
    })

    if (!response.ok) return null
    const json = (await response.json()) as Record<string, unknown>
    const sub = typeof json.sub === 'string' ? json.sub : ''
    if (!sub) return null

    return {
      sub,
      name: typeof json.name === 'string' ? json.name : null,
      email: typeof json.email === 'string' ? json.email : null,
      preferredUsername:
        typeof json.preferred_username === 'string'
          ? json.preferred_username
          : null,
    }
  } catch {
    return null
  }
}

export async function GET(request: NextRequest) {
  try {
    const code = request.nextUrl.searchParams.get('code')
    const state = request.nextUrl.searchParams.get('state')
    const stateCookie = request.cookies.get(AUTH_STATE_COOKIE)?.value

    if (!code || !state || !stateCookie) {
      throw new Error('Parameter login Keycloak tidak valid.')
    }

    const [expectedState, redirectTarget] = stateCookie.split('|')
    if (!expectedState || expectedState !== state) {
      throw new Error('State login tidak cocok. Ulangi proses login.')
    }

    const config = getKeycloakConfig()
    const endpoints = buildKeycloakEndpoints(config.issuer)
    const origin = resolveAppOrigin(request)
    const callbackUrl = `${origin}/api/auth/callback`

    const formBody = new URLSearchParams()
    formBody.set('grant_type', 'authorization_code')
    formBody.set('client_id', config.clientId)
    formBody.set('client_secret', config.clientSecret)
    formBody.set('code', code)
    formBody.set('redirect_uri', callbackUrl)

    const tokenResponse = await fetch(endpoints.token, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formBody.toString(),
      cache: 'no-store',
    })

    if (!tokenResponse.ok) {
      const rawText = await tokenResponse.text()
      throw new Error(
        `Gagal menukar authorization code: ${rawText || tokenResponse.statusText}`,
      )
    }

    const tokenJson = (await tokenResponse.json()) as TokenResponse
    const accessToken = String(tokenJson.access_token || '').trim()
    const idToken = String(tokenJson.id_token || '').trim()
    const expiresIn = Number.isFinite(tokenJson.expires_in)
      ? Number(tokenJson.expires_in)
      : 3600

    if (!accessToken) {
      throw new Error('Access token dari Keycloak tidak tersedia.')
    }

    let user = await fetchUserInfo(endpoints.userinfo, accessToken)
    if (!user && idToken) {
      const payload = decodeJwtPayload(idToken)
      const sub = typeof payload.sub === 'string' ? payload.sub : ''
      if (sub) {
        user = {
          sub,
          name: typeof payload.name === 'string' ? payload.name : null,
          email: typeof payload.email === 'string' ? payload.email : null,
          preferredUsername:
            typeof payload.preferred_username === 'string'
              ? payload.preferred_username
              : null,
        }
      }
    }

    if (!user) {
      throw new Error('Data pengguna tidak ditemukan dari Keycloak.')
    }

    const allowedEmailDomain =
      process.env.ALLOWED_LOGIN_EMAIL_DOMAIN?.trim().toLowerCase()
    const userEmail = (user.email || '').trim().toLowerCase()
    if (!userEmail || !userEmail.endsWith(`@${allowedEmailDomain}`)) {
      throw new Error(
        `Hanya email @${allowedEmailDomain} yang diizinkan untuk login.`,
      )
    }

    const now = Date.now()
    const expiresAt =
      now + Math.max(60, Math.min(expiresIn, 60 * 60 * 12)) * 1000
    const sessionValue = encodeSession({
      user,
      expiresAt,
    })

    const safeRedirect =
      redirectTarget &&
      redirectTarget.startsWith('/') &&
      !redirectTarget.startsWith('//')
        ? redirectTarget
        : '/'

    const response = NextResponse.redirect(new URL(safeRedirect, request.url))
    response.cookies.set(AUTH_SESSION_COOKIE, sessionValue, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: Math.floor((expiresAt - now) / 1000),
    })
    response.cookies.set(AUTH_STATE_COOKIE, '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    })
    return response
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Login Keycloak gagal.'
    const target = new URL('/login', request.url)
    target.searchParams.set('error', message)
    const response = NextResponse.redirect(target)
    response.cookies.set(AUTH_STATE_COOKIE, '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    })
    return response
  }
}

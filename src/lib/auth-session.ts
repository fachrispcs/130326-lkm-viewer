import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { NextRequest } from 'next/server'

export const AUTH_SESSION_COOKIE = 'lkm_auth_session'
export const AUTH_STATE_COOKIE = 'lkm_auth_state'

export type SessionUser = {
  sub: string
  name: string | null
  email: string | null
  preferredUsername: string | null
}

export type AuthSession = {
  user: SessionUser
  expiresAt: number
}

type KeycloakConfig = {
  issuer: string
  clientId: string
  clientSecret: string
  scope: string
}

function getAuthSecret(): string {
  const secret = process.env.AUTH_SECRET?.trim()
  if (!secret) {
    throw new Error('AUTH_SECRET belum diset. Isi AUTH_SECRET di .env.local.')
  }
  return secret
}

function signPayload(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

export function encodeSession(session: AuthSession): string {
  const secret = getAuthSecret()
  const payload = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url')
  const signature = signPayload(payload, secret)
  return `${payload}.${signature}`
}

export function decodeSession(rawCookieValue: string | undefined): AuthSession | null {
  if (!rawCookieValue) return null
  const secret = process.env.AUTH_SECRET?.trim()
  if (!secret) return null

  const [payload, signature] = rawCookieValue.split('.')
  if (!payload || !signature) return null

  const expectedSignature = signPayload(payload, secret)

  const signatureBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expectedSignature)

  if (signatureBuffer.length !== expectedBuffer.length) {
    return null
  }

  if (!timingSafeEqual(signatureBuffer, expectedBuffer)) {
    return null
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as AuthSession
    if (!parsed || typeof parsed !== 'object') return null
    if (!parsed.user || typeof parsed.user !== 'object') return null
    if (typeof parsed.user.sub !== 'string' || !parsed.user.sub.trim()) return null
    if (!Number.isFinite(parsed.expiresAt)) return null
    if (Date.now() >= parsed.expiresAt) return null
    return parsed
  } catch {
    return null
  }
}

export function getSessionFromRequest(request: NextRequest): AuthSession | null {
  const raw = request.cookies.get(AUTH_SESSION_COOKIE)?.value
  return decodeSession(raw)
}

export function getKeycloakConfig(): KeycloakConfig {
  const issuer = process.env.KEYCLOAK_ISSUER?.trim()
  const clientId = process.env.KEYCLOAK_CLIENT_ID?.trim()
  const clientSecret = process.env.KEYCLOAK_CLIENT_SECRET?.trim()
  const scope = process.env.KEYCLOAK_SCOPE?.trim() || 'openid profile email'

  if (!issuer || !clientId || !clientSecret) {
    throw new Error(
      'Konfigurasi Keycloak belum lengkap. Isi KEYCLOAK_ISSUER, KEYCLOAK_CLIENT_ID, dan KEYCLOAK_CLIENT_SECRET.',
    )
  }

  return {
    issuer: issuer.replace(/\/+$/, ''),
    clientId,
    clientSecret,
    scope,
  }
}

export function buildKeycloakEndpoints(issuer: string) {
  return {
    authorization: `${issuer}/protocol/openid-connect/auth`,
    token: `${issuer}/protocol/openid-connect/token`,
    userinfo: `${issuer}/protocol/openid-connect/userinfo`,
    logout: `${issuer}/protocol/openid-connect/logout`,
  }
}

export function createOauthState(): string {
  return randomBytes(32).toString('base64url')
}

export function resolveAppOrigin(request: NextRequest): string {
  const fromEnv = process.env.NEXT_PUBLIC_APP_URL?.trim()
  if (fromEnv) {
    return fromEnv.replace(/\/+$/, '')
  }

  return request.nextUrl.origin
}

export function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split('.')
  if (parts.length < 2) return {}

  try {
    const payload = Buffer.from(parts[1], 'base64url').toString('utf8')
    return JSON.parse(payload) as Record<string, unknown>
  } catch {
    return {}
  }
}

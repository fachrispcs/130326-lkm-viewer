import { NextRequest, NextResponse } from 'next/server'
import {
  AUTH_STATE_COOKIE,
  buildKeycloakEndpoints,
  createOauthState,
  getKeycloakConfig,
  resolveAppOrigin,
} from '@/lib/auth-session'

export const runtime = 'nodejs'

export async function GET(request: NextRequest) {
  try {
    const config = getKeycloakConfig()
    const endpoints = buildKeycloakEndpoints(config.issuer)
    const origin = resolveAppOrigin(request)
    const callbackUrl = `${origin}/api/auth/callback`
    const state = createOauthState()

    const redirectTo = request.nextUrl.searchParams.get('redirect') || '/'
    const authorizationUrl = new URL(endpoints.authorization)
    authorizationUrl.searchParams.set('client_id', config.clientId)
    authorizationUrl.searchParams.set('response_type', 'code')
    authorizationUrl.searchParams.set('scope', config.scope)
    authorizationUrl.searchParams.set('redirect_uri', callbackUrl)
    authorizationUrl.searchParams.set('state', state)

    const response = NextResponse.redirect(authorizationUrl)
    response.cookies.set(AUTH_STATE_COOKIE, `${state}|${redirectTo}`, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 10,
    })
    return response
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Gagal memulai login Keycloak.'
    const target = new URL('/login', request.url)
    target.searchParams.set('error', message)
    return NextResponse.redirect(target)
  }
}

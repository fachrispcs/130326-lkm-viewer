import { NextRequest, NextResponse } from 'next/server'
import {
  AUTH_SESSION_COOKIE,
  buildKeycloakEndpoints,
  getKeycloakConfig,
  resolveAppOrigin,
} from '@/lib/auth-session'

export const runtime = 'nodejs'

export async function GET(request: NextRequest) {
  const origin = resolveAppOrigin(request)
  const localLoginUrl = new URL('/login', origin)

  try {
    const config = getKeycloakConfig()
    const endpoints = buildKeycloakEndpoints(config.issuer)
    const logoutUrl = new URL(endpoints.logout)
    logoutUrl.searchParams.set('post_logout_redirect_uri', localLoginUrl.toString())
    logoutUrl.searchParams.set('client_id', config.clientId)

    const response = NextResponse.redirect(logoutUrl)
    response.cookies.set(AUTH_SESSION_COOKIE, '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    })
    return response
  } catch {
    const response = NextResponse.redirect(localLoginUrl)
    response.cookies.set(AUTH_SESSION_COOKIE, '', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    })
    return response
  }
}

# AGENTS.md

This guide is for agents/contributors working on the `lkm-viewer` repository.

## 1) Application Purpose

This Next.js app is used to:
- Upload LKM PDFs (batch)
- Render PDF pages to images in the browser
- Run OCR through Google Vision on the backend
- Validate LKM output
- Export summary data to `.xlsx`

## 2) Stack and Routing Pattern

- Framework: Next.js App Router (`src/app`)
- Main UI: `src/app/page.tsx`
- Login page: `src/app/login/page.tsx`
- API routes: `src/app/api/**/route.ts`

Important routes:
- `/` -> main validator page
- `/login` -> Keycloak login page
- `/api/auth/login` -> OIDC login start
- `/api/auth/callback` -> OIDC callback
- `/api/auth/session` -> session check
- `/api/auth/logout` -> logout
- `/api/parse-pdf` -> OCR + parsing + validation endpoint

## 3) Keycloak Login Flow (Current Behavior)

1. User opens `/`.
2. Frontend calls `/api/auth/session`.
3. If session is invalid -> redirect to `/login`.
4. Login button calls `/api/auth/login`.
5. User is redirected to the Keycloak authorize endpoint.
6. Keycloak redirects back to `/api/auth/callback?code=...&state=...`.
7. Callback exchanges code for token, fetches user info, validates email domain, then sets app session cookie.
8. User is redirected back to `/`.

Notes:
- Login is restricted to allowed email domains.
- Default domain: `pcsindonesia.co.id`.
- Override with `ALLOWED_LOGIN_EMAIL_DOMAIN` env.

## 4) Environment Configuration

Minimum `.env.local`:

```env
AUTH_SECRET=<random string>
KEYCLOAK_ISSUER=https://<keycloak-host>/realms/<realm>
KEYCLOAK_CLIENT_ID=<client-id>
KEYCLOAK_CLIENT_SECRET=<client-secret>
NEXT_PUBLIC_APP_URL=http://localhost:3000
ALLOWED_LOGIN_EMAIL_DOMAIN=pcsindonesia.co.id
```

Google Vision variables are still required for OCR features (see `README.md`).

## 5) Key Code Locations

- Auth/session utilities: `src/lib/auth-session.ts`
- Login start: `src/app/api/auth/login/route.ts`
- Callback + email domain whitelist: `src/app/api/auth/callback/route.ts`
- Session check endpoint: `src/app/api/auth/session/route.ts`
- Logout: `src/app/api/auth/logout/route.ts`
- OCR endpoint protection: `src/app/api/parse-pdf/route.ts`
- Main page (client-side auth guard): `src/app/page.tsx`

## 6) Change Rules

- Never commit real secrets to the repository.
- Do not rename env variables without updating all references and documentation.
- If you change auth flow, ensure:
  - `/` remains protected
  - `/api/parse-pdf` still returns `401` for invalid session
  - email domain restriction remains enforced
- Keep Indonesian wording consistent when editing end-user UI text.

## 7) Validation Before Submit

Run:

```bash
npx eslint src
npx tsc --noEmit
npm run build
```

If global `npm run lint` scans generated folders (like `.next-docker`) and becomes noisy, prioritize linting `src/**`.

## 8) Known Gotchas

- Keep session cookie payload small (avoid storing large tokens) to prevent cookie overflow.
- In Keycloak client settings, redirect URI must exactly match the app callback.
- If login succeeds but user is redirected back to login, check:
  - session cookie is being set
  - `AUTH_SECRET` is valid and consistent
  - user email matches the allowed domain

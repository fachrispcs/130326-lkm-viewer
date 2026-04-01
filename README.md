# PDF to JSON Viewer (Next.js + Google Vision)

Aplikasi Next.js untuk upload PDF, konversi per halaman menjadi image di browser, lalu OCR memakai Google Vision (service account).

## Prasyarat

- Node.js >= 20.9
- npm

## Menjalankan

```bash
npm install
npm run dev
```

Buka `http://localhost:3000`.

## Konfigurasi Google Vision

Set salah satu opsi berikut di `.env.local`.

Opsi 1 (disarankan):

```env
GOOGLE_VISION_SERVICE_ACCOUNT_JSON={"type":"service_account",...}
```

Opsi 2 (field terpisah):

```env
GOOGLE_VISION_PROJECT_ID=...
GOOGLE_VISION_CLIENT_EMAIL=...
GOOGLE_VISION_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
GOOGLE_VISION_TOKEN_URI=https://oauth2.googleapis.com/token
```

## Konfigurasi Login Keycloak

Tambahkan variabel berikut di `.env.local`:

```env
AUTH_SECRET=isi-string-random-panjang
KEYCLOAK_ISSUER=https://keycloak.example.com/realms/<nama-realm>
KEYCLOAK_CLIENT_ID=<client-id>
KEYCLOAK_CLIENT_SECRET=<client-secret>
NEXT_PUBLIC_APP_URL=http://localhost:3000
ALLOWED_LOGIN_EMAIL_DOMAIN=pcsindonesia.co.id
# Optional:
# KEYCLOAK_SCOPE="openid profile email"
```

Atur juga `Valid redirect URIs` di client Keycloak:

- `http://localhost:3000/api/auth/callback`

## Endpoint

- `POST /api/parse-pdf`
- `multipart/form-data`
- Field:
  - `receiptImages` (wajib, image hasil render halaman PDF dari frontend)

## Cara parsing

1. Frontend merender PDF ke image per halaman.
2. Backend mengambil access token OAuth2 dari service account.
3. Backend menjalankan OCR `DOCUMENT_TEXT_DETECTION` ke Google Vision untuk tiap halaman.
4. OCR text dipakai untuk membentuk output JSON dan validasi LKM.

Respons API menyertakan `parseMode: frontend_pdf_to_image_google_vision`.

## Alur Auth

- Login page: `GET /login`
- Start login: `GET /api/auth/login`
- Callback Keycloak: `GET /api/auth/callback`
- Check sesi: `GET /api/auth/session`
- Logout: `GET /api/auth/logout`

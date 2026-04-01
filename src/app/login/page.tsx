'use client'

import { useState } from 'react'

export default function LoginPage() {
  const [error] = useState(() => {
    if (typeof window === 'undefined') return ''
    return new URLSearchParams(window.location.search).get('error') || ''
  })

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-10">
      <main className="mx-auto w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
        <h1 className="text-2xl font-bold text-slate-900">Login LKM Validator</h1>
        <p className="mt-2 text-sm text-slate-600">
          Masuk menggunakan akun Keycloak untuk mengakses proses OCR dan validasi LKM.
        </p>

        {error ? (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        ) : null}

        <div className="mt-6">
          <a
            href="/api/auth/login"
            className="inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
          >
            Masuk dengan Keycloak
          </a>
        </div>
      </main>
    </div>
  )
}

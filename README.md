# PDF to JSON Viewer (Next.js + OpenAI)

Aplikasi Next.js untuk:
- Upload file PDF lokal, atau
- Input link PDF / Google Drive PDF

Kemudian konten PDF diubah menjadi JSON object menggunakan OpenAI, termasuk OCR untuk
teks pada gambar di dalam PDF (contoh: gambar struk di dalam LKM).

## Prasyarat

- Node.js >= 20.9
- npm

Di mesin ini sudah dipasang:
- Node.js `v20.20.1`
- npm `10.8.2`

## Menjalankan

```bash
npm install
npm run dev
```

Buka `http://localhost:3000`.

## Alur API key (sesi pertama)

Saat pertama kali membuka aplikasi dalam satu sesi browser:
1. User wajib memasukkan API key OpenAI.
2. Key disimpan di `sessionStorage` browser (hanya untuk sesi aktif).
3. Key dikirim ke API route saat proses konversi PDF.

## Endpoint

- `POST /api/parse-pdf`
- `multipart/form-data`
- Field:
  - `apiKey` (wajib)
  - `file` (opsional, PDF)
  - `driveUrl` (opsional, link PDF / Google Drive)

Minimal isi salah satu dari `file` atau `driveUrl`.

## Cara parsing terbaru

API route sekarang menggunakan 1 alur tetap:
1. PDF dikonversi ke gambar per halaman.
2. Gambar hasil konversi dikirim ke OpenAI Vision untuk diubah menjadi JSON.

Respons API sekarang menyertakan `parseMode` agar terlihat mode mana yang dipakai.

## Output JSON LKM (label sebagai key)

Selain struktur umum sebelumnya, hasil `result` sekarang menyertakan:

- `lkmLabelPairs`: pasangan mentah dari model untuk label-nilai LKM.
- `lkmFields`: object key-value hasil normalisasi label.
- `receipts[].labelFields`: key-value label khusus struk pada index terkait (jika ada).
- `retrievedData`: ringkasan data wajib yang di-retrieve:
  - `tanggalKunjungan`
  - `dataMerchant`
  - `keteranganKunjungan`
  - `receiptPurchase`
  - `strukRefundQr`
  - `strukVoidBrizzi`

Struktur terbaru `retrievedData.receiptPurchase[]`:

```json
{
  "merchant_name": "string | null",
  "branch_office": "string | null",
  "merchant_address_lines": ["string", "string"],
  "card_type": "string | null",
  "card_number": "string | null",
  "sale": {
    "date": "string | null",
    "time": "string | null",
    "batch": "string | null",
    "trace_number": "string | null",
    "ref_number": "string | null",
    "appr": "string | null"
  },
  "amount_transaction": "number | null"
}
```

Catatan:
- `receiptPurchase` sekarang mengikuti format struk EDC BRI (urutan atas ke bawah setelah logo BRI).
- `card_number` tetap ada dan bernilai `null` jika bukan transaksi debit atau tidak terbaca.
- Perubahan format hanya diterapkan ke `receiptPurchase`; `strukRefundQr` dan `strukVoidBrizzi` tetap seperti sebelumnya.

Aturan normalisasi:

- Key label diubah ke `snake_case`.
- Jika label sama muncul berulang, nilainya digabung ke array string.
- Label kosong atau nilai kosong diabaikan.

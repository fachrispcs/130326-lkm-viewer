import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PDF to JSON with Google Vision",
  description: "Upload PDF atau link Google Drive dan ubah jadi JSON object",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id">
      <body className="antialiased">{children}</body>
    </html>
  );
}

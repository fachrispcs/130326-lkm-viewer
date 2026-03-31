import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PDF OCR LKM Validator",
  description: "Upload PDF lalu ekstrak data terstruktur dan validasi LKM",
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

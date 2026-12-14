import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Tenant AI Workspace — Multi-Tenant AI SaaS Starter",
  description:
    "Isolated multi-tenant AI marketing and operations workspace with PostgreSQL RLS, persistent tenant memory, and Stripe metered billing.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-paper text-ink">{children}</body>
    </html>
  );
}

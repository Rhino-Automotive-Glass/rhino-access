import type { Metadata } from "next";
import { Inter } from 'next/font/google';
import "./globals.css";
import { branding } from "@/app/lib/branding";

const inter = Inter({
  subsets: ['latin'],
  display: 'swap',
  variable: '--font-inter',
});

// Title and tab icon come from this installation's branding only: neutral
// installations get the neutral mark, never another installation's icon.
export const metadata: Metadata = {
  title: branding.productName,
  description: "User and permission management",
  icons: { icon: branding.icon },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={inter.variable}>
      <body className={`${inter.className} font-sans antialiased`}>
        {children}
      </body>
    </html>
  );
}

import type { Metadata } from "next";
import Script from "next/script";
import { Outfit, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

import { AuthProvider } from "@/components/AuthProvider";
import { ThemeProvider } from "@/components/ThemeProvider";
import { AiProvider } from "@/components/ai/AiContext";
import { LanguageProvider } from "@/app/i18n/LanguageContext";
import PostHogProvider from "@/components/PostHogProvider";
import PostHogPageView from "@/components/PostHogPageView";

const outfit = Outfit({
  subsets: ["latin"],
  variable: "--font-outfit",
});

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-jakarta",
});

export const metadata: Metadata = {
  title: "Fiinny - The Secure, Privacy-First Personal Finance App for India",
  description: "Fiinny auto-tracks your expenses from bank SMS and email, splits bills with friends, and shows you where your money goes. We never sell your data.",
  keywords: ["personal finance app India", "expense tracker India", "bill splitting app India", "privacy-first finance app", "IIT startup India", "automated expense tracking SMS"],
  manifest: "/manifest.json",
  icons: {
    icon: "/icon.png",
    apple: "/icon.png",
  },
  openGraph: {
    title: "Fiinny - The Secure, Privacy-First Personal Finance App",
    description: "Automated expense tracking and bill splitting for India. We never sell your data.",
    url: "https://fiinny.com",
    siteName: "Fiinny",
    images: [
      {
        url: "/hero-global.png",
        width: 1200,
        height: 630,
        alt: "Fiinny - Personal Finance App",
      },
    ],
    locale: "en_IN",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Fiinny - Privacy-First Expense Tracker",
    description: "Auto-track expenses, split bills, and see where your money goes. We never sell your data.",
    images: ["/hero-global.png"],
    creator: "@fiinnyapp",
  },
  verification: {
    google: process.env.NEXT_PUBLIC_GOOGLE_VERIFICATION || "your-google-verification-code",
    other: {
      "msvalidate.01": "63528BE2F8B1E121FA552EB1015935CE",
    },
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  // Lets AdSense verify site ownership without loading ads on every page.
  other: {
    "google-adsense-account": "ca-pub-3087779657197986",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning className={`${outfit.variable} ${jakarta.variable}`}>
      <body className="antialiased font-sans" suppressHydrationWarning>
        {/* AdSense loads only on blog pages for signed-out visitors
            (components/ads/AdSenseScript.tsx) — not site-wide, so no ads on
            the dashboard, login or other screens without content. */}
        <Script id="fiinny-schema" type="application/ld+json">
          {`
            {
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              "name": "Fiinny",
              "applicationCategory": "FinanceApplication",
              "operatingSystem": "Android, iOS, Web",
              "datePublished": "2024-01-01",
              "offers": {
                "@type": "Offer",
                "price": "0",
                "priceCurrency": "INR"
              },
              "description": "Fiinny is a privacy-first personal finance tracker that helps you auto-track expenses from SMS and email, split bills, and see where your money goes. Your data is encrypted in transit and at rest, and we never sell it.",
              "author": {
                "@type": "Organization",
                "name": "Fiinny",
                "location": {
                  "@type": "Place",
                  "address": {
                    "@type": "PostalAddress",
                    "addressLocality": "Hyderabad",
                    "addressCountry": "IN"
                  }
                }
              }
            }
          `}
        </Script>
        <Script id="fiinny-org-schema" type="application/ld+json">
          {`
            {
              "@context": "https://schema.org",
              "@type": "Organization",
              "name": "Fiinny",
              "url": "https://fiinny.com",
              "logo": "https://fiinny.com/icon.png",
              "sameAs": [
                "https://www.instagram.com/fiinnyapp/",
                "https://www.linkedin.com/company/fiinny-inc/",
                "https://twitter.com/fiinnyapp",
                "https://apps.apple.com/in/app/fiinny-expense-split-money/id6751309482",
                "https://play.google.com/store/apps/details?id=com.KaranArjunTechnologies.lifemap"
              ],
              "description": "Fiinny is the privacy-first financial operating system for minimalist expense tracking and bill splitting."
            }
          `}
        </Script>
        <Script id="fiinny-faq-schema" type="application/ld+json">
          {`
            {
              "@context": "https://schema.org",
              "@type": "FAQPage",
              "mainEntity": [
                {
                  "@type": "Question",
                  "name": "Is Fiinny free?",
                  "acceptedAnswer": { "@type": "Answer", "text": "Yes. Fiinny is free forever for individual users. Fiinny Premium adds an ad-free experience, Fiinny Brain AI insights, CSV and PDF export, unlimited manual accounts, monthly spending analysis and budget alerts." }
                },
                {
                  "@type": "Question",
                  "name": "Does Fiinny read my OTPs?",
                  "acceptedAnswer": { "@type": "Answer", "text": "No. Fiinny only uses bank transaction SMS messages (e.g. 'Rs 500 debited from your account'). Messages that only contain an OTP are skipped, and OTP lines are masked in the transaction text we save." }
                },
                {
                  "@type": "Question",
                  "name": "How does SMS expense tracking work?",
                  "acceptedAnswer": { "@type": "Answer", "text": "With your permission, Fiinny reads bank transaction SMS on your phone and turns them into categorized expenses in your Fiinny account. Your transactions, including the text of the bank alert, are synced to your account in Google Cloud (Firebase), encrypted in transit (TLS) and at rest (AES-256). We never sell your data." }
                },
                {
                  "@type": "Question",
                  "name": "Is Fiinny available on iOS?",
                  "acceptedAnswer": { "@type": "Answer", "text": "Yes. Fiinny is available on both iOS (App Store) and Android (Play Store). Search for Fiinny or use the download links at fiinny.com/download." }
                },
                {
                  "@type": "Question",
                  "name": "Does Fiinny sell my financial data?",
                  "acceptedAnswer": { "@type": "Answer", "text": "Never. Fiinny makes money from paid plans and ads, not from selling your data. Your financial habits are yours alone." }
                },
                {
                  "@type": "Question",
                  "name": "Can I use Fiinny to file my ITR?",
                  "acceptedAnswer": { "@type": "Answer", "text": "Not yet. Tax planning is in development and Fiinny does not file tax returns today. You can tag your expenses in Fiinny and, with Premium, export them as CSV or PDF to share with your CA." }
                }
              ]
            }
          `}
        </Script>
        <AuthProvider>
          <LanguageProvider>
            <PostHogProvider>
              <ThemeProvider>
                <AiProvider>
                  <PostHogPageView />
                  {children}
                </AiProvider>
              </ThemeProvider>
            </PostHogProvider>
          </LanguageProvider>
        </AuthProvider>
      </body>
    </html>
  );
}

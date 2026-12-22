import type { Metadata } from "next";
import HowItWorksClient from "./HowItWorksClient";
import { LanguageProvider } from "@/app/i18n/LanguageContext";

export const metadata: Metadata = {
  title: "How Fiinny Works — Auto Track, Split Bills, Check Your Loan",
  description: "See exactly how Fiinny automatically tracks your expenses from SMS, splits bills with friends, and checks whether you're overpaying on a loan.",
  openGraph: {
    title: "How Fiinny Works — Auto Track, Split Bills, Check Your Loan",
    description: "Simple steps to full financial clarity. Fiinny auto-captures transactions, splits bills instantly, and gives you real-time insights.",
    url: "https://fiinny.com/how-it-works",
  },
};

export default function HowItWorks() {
  return <LanguageProvider><HowItWorksClient /></LanguageProvider>;
}

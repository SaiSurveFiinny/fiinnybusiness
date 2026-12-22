import type { Metadata } from "next";
import BusinessPageClient from "./BusinessPageClient";

export const metadata: Metadata = {
  title: "Fiinny Business — Retail Distribution & SaaS Platform",
  description: "Fiinny Business helps distribution businesses manage retail orders, catalogs, and payments. Karan Arjun Power Plus, a power solutions brand, runs its retailer ordering portal on Fiinny Business.",
  openGraph: {
    title: "Fiinny Business — Retail Distribution & SaaS Platform",
    description: "Powering India's distribution economy with smart catalog management, retailer self-ordering, and Razorpay-integrated payments.",
    url: "https://fiinny.com/business",
  },
};

export default function BusinessPage() {
  return <BusinessPageClient />;
}

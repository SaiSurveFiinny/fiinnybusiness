import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: "Trust & Security at Fiinny",
  description: "How Fiinny protects your financial data: encrypted in transit and at rest, access restricted to your account, and never sold.",
  keywords: ["Fiinny security", "privacy-first finance", "expense tracker data encryption", "Fiinny privacy"],
};

export default function TrustLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}

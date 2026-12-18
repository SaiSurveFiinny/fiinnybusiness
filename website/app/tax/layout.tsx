import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: "Tax planning — coming soon | Fiinny",
  description: "We're building tax planning into Fiinny. Today you can track and tag your expenses for tax time and export them as CSV or PDF for your CA.",
  keywords: ["Fiinny tax planning", "expense tracker for tax time", "export expenses for CA", "expense tracker India"],
};

export default function TaxLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}

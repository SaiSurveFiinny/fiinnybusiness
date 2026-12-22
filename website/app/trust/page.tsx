import React from "react";
import TrustPageContent from "./components/TrustPageContent";

export const metadata = {
    title: 'Trust & Security | Fiinny',
    description: 'Your financial data belongs to you. Fiinny encrypts it in transit and at rest, restricts access to your account, and never sells it.',
};

export default function TrustPage() {
    return <TrustPageContent />;
}

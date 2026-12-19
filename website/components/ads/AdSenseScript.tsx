"use client";

import Script from "next/script";
import { useEffect, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "@/lib/firebase";

/** Fiinny's Google publisher id (same account as the AdMob apps). */
export const ADSENSE_CLIENT = "ca-pub-3087779657197986";

/**
 * Ads are shown only to signed-out visitors. Signed-in users — including
 * Premium, whose plan promises an ad-free experience — never see them.
 * Starts as false so nothing loads before the auth state is known.
 */
export function useShowAds(): boolean {
    const [show, setShow] = useState(false);
    useEffect(() => onAuthStateChanged(auth, (user) => setShow(!user)), []);
    return show;
}

/**
 * Loads the AdSense library. Render it only on pages with real publisher
 * content (blog articles, blog index) — never on the dashboard, login, forms
 * or other screens without content: AdSense flags "Google-served ads on
 * screens without publisher content" (that is what flagged the KaranArjun
 * site). Keep Auto ads OFF in AdSense, or exclude /dashboard*, /login,
 * /portal*, /admin* there, because a client-side navigation keeps the script
 * loaded.
 */
export default function AdSenseScript() {
    const show = useShowAds();
    if (!show) return null;
    return (
        <Script
            id="adsbygoogle-js"
            async
            strategy="afterInteractive"
            src={`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`}
            crossOrigin="anonymous"
        />
    );
}

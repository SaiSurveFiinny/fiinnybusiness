"use client";

import React, { useEffect, useRef } from "react";
import { ADSENSE_CLIENT, useShowAds } from "@/components/ads/AdSenseScript";

interface AdProps {
    /** A real AdSense ad-unit slot id (digits, from AdSense → Ads → By ad unit). */
    slot?: string;
    format?: "auto" | "fluid" | "rectangle" | "vertical" | "horizontal";
    className?: string;
}

/**
 * Manual AdSense unit for blog pages. Renders nothing when:
 *  - no real slot id is configured (the old placeholders "unique-article-slot-id"
 *    and "3087779657" were not ad units, so only an empty "Advertisement" box showed),
 *  - the visitor is signed in (incl. Premium, promised ad-free).
 * Needs <AdSenseScript /> on the page (app/blog/layout.tsx provides it).
 */
export default function BlogAd({ slot, format = "auto", className = "" }: AdProps) {
    const show = useShowAds();
    const hasInitialized = useRef(false);
    const validSlot = !!slot && /^\d{6,}$/.test(slot);

    useEffect(() => {
        if (!show || !validSlot || hasInitialized.current) return;
        try {
            // @ts-ignore — adsbygoogle is injected by the AdSense script
            (window.adsbygoogle = window.adsbygoogle || []).push({});
            hasInitialized.current = true;
        } catch (err) {
            console.error("AdSense error:", err);
        }
    }, [show, validSlot]);

    if (!show || !validSlot) return null;

    return (
        <div className={`my-12 flex flex-col items-center overflow-hidden w-full ${className}`}>
            <div className="text-[10px] font-black text-slate-300 uppercase tracking-widest mb-2 text-center w-full">
                Advertisement
            </div>
            <ins
                className="adsbygoogle"
                style={{ display: "block", minWidth: "250px", minHeight: "90px", width: "100%" }}
                data-ad-client={ADSENSE_CLIENT}
                data-ad-slot={slot}
                data-ad-format={format}
                data-full-width-responsive="true"
            />
        </div>
    );
}

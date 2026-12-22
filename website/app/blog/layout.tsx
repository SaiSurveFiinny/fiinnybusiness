import type { ReactNode } from "react";
import AdSenseScript from "@/components/ads/AdSenseScript";

// The blog is the only part of the site that loads AdSense: it is the content
// AdSense reviews and the only place ads make sense. See AdSenseScript.
export default function BlogLayout({ children }: { children: ReactNode }) {
    return (
        <>
            <AdSenseScript />
            {children}
        </>
    );
}

"use client";

import React from "react";

export default function TestimonialsSection() {
  return (
    <section className="py-32 bg-white border-t border-slate-100">
      <div className="max-w-7xl mx-auto px-6 md:px-12 lg:px-24">
        <div className="text-center mb-16">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-teal-50 text-teal-700 text-xs font-bold uppercase tracking-widest mb-6 border border-teal-100">
            Reviews
          </div>
          <h2 className="text-3xl lg:text-5xl font-black text-slate-900 tracking-tight mb-6">
            Money management for people <br /> who <span className="text-teal-600">take it seriously.</span>
          </h2>
          <p className="text-lg text-slate-500 font-medium max-w-2xl mx-auto">
            Read reviews from our users on the App Store and Google Play.
          </p>
        </div>

        {/* Store links */}
        <div className="mt-10 flex flex-wrap gap-4 justify-center">
          <a
            href="https://apps.apple.com/in/app/fiinny-expense-split-money/id6751309482"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-slate-900 text-white text-sm font-bold hover:bg-slate-800 transition-colors"
          >
            ⭐ Rate us on App Store
          </a>
          <a
            href="https://play.google.com/store/apps/details?id=com.KaranArjunTechnologies.lifemap"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-teal-600 text-white text-sm font-bold hover:bg-teal-700 transition-colors"
          >
            ⭐ Rate us on Play Store
          </a>
        </div>
      </div>
    </section>
  );
}

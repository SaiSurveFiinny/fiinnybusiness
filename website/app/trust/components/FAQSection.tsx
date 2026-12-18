'use client';

import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Plus, Minus } from 'lucide-react';

const questions = [
    {
        question: "What happens if I lose my phone?",
        answer: "Your data isn't lost with your phone. It is synced to your Fiinny account in Google Cloud (Firebase), so you can sign in on a new phone and pick up where you left off. Fiinny doesn't have a separate app lock, so anyone who can unlock your phone can open the app. Keep a screen lock (PIN, pattern or biometrics) on your phone, and if you think someone else has access to your account, email support@fiinny.com."
    },
    {
        question: "Can Fiinny employees see my bank balance?",
        answer: "Your transactions are synced to your Fiinny account in Google Cloud (Firebase). They are encrypted in transit (TLS) and at rest (AES-256), and security rules restrict access to your account. Our team accesses your data only to provide support you ask for, or when we are legally required to."
    },
    {
        question: "Do you sell my spending data to advertisers?",
        answer: "Absolutely not. You are our customer, not our product. Fiinny makes money from paid plans and ads, not from your data. We do not sell, rent, or trade your personal or financial information to third parties."
    },
    {
        question: "Is my data backed up to the cloud?",
        answer: "Yes. Your data is synced to your Fiinny account in Google Cloud (Firebase), encrypted in transit (TLS) and at rest (AES-256), with access restricted to your account by security rules. You can delete your account from the Profile screen in the app, or email support@fiinny.com to ask us to delete your data."
    },
    {
        question: "Why do you need SMS permission?",
        answer: "SMS permission is optional. We use it to automate expense tracking: Fiinny reads transaction alerts from your bank on your phone and saves the transaction, along with the text of the alert, to your Fiinny account. Messages that only contain an OTP are skipped. You can choose to enter transactions manually if you prefer."
    }
];

const FAQItem = ({ question, answer, isOpen, toggle }: any) => (
    <div className="border-b border-slate-100 last:border-0">
        <button
            onClick={toggle}
            className="w-full py-6 flex items-center justify-between text-left group"
        >
            <span className={`text-lg font-medium transition-colors ${isOpen ? 'text-teal-600' : 'text-slate-900 group-hover:text-teal-600'}`}>
                {question}
            </span>
            <div className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${isOpen ? 'bg-teal-50 text-teal-600' : 'bg-slate-50 text-slate-400 group-hover:bg-teal-50 group-hover:text-teal-500'}`}>
                {isOpen ? <Minus size={16} /> : <Plus size={16} />}
            </div>
        </button>
        <AnimatePresence>
            {isOpen && (
                <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: "auto", opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    className="overflow-hidden"
                >
                    <p className="pb-6 text-slate-600 leading-relaxed max-w-3xl">
                        {answer}
                    </p>
                </motion.div>
            )}
        </AnimatePresence>
    </div>
);

export default function FAQSection() {
    const [openIndex, setOpenIndex] = useState<number | null>(0);

    return (
        <section className="bg-white py-24 px-4">
            <div className="max-w-3xl mx-auto">
                <h2 className="text-3xl font-bold text-slate-900 mb-12 text-center">
                    Common Questions
                </h2>
                <div className="bg-white rounded-2xl">
                    {questions.map((q, i) => (
                        <FAQItem
                            key={i}
                            {...q}
                            isOpen={openIndex === i}
                            toggle={() => setOpenIndex(openIndex === i ? null : i)}
                        />
                    ))}
                </div>
            </div>
        </section>
    );
}

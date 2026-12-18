/**
 * Display helpers for parsed transactions (expenses / incomes).
 *
 * Parsed docs often carry the raw email/SMS text in `note` and a junk
 * `counterparty` scraped from the email footer ("BLOCK UPI", "CALL US", ...).
 * These helpers turn a stored transaction into clean, honest UI strings
 * without changing what is stored. The raw note stays available to the
 * details view.
 */

export interface TxDisplayInput {
    amount: number;
    note?: string | null;
    title?: string | null;
    counterparty?: string | null;
    category?: string | null;
    instrument?: string | null;
    instrumentNetwork?: string | null;
    issuerBank?: string | null;
    cardLast4?: string | null;
    cardType?: string | null;
    fx?: Record<string, any> | null;
    kind?: string;
    sourceRecord?: { merchant?: string | null } | null;
}

// ---------------------------------------------------------------------------
// Counterparty validation
// ---------------------------------------------------------------------------

const JUNK_COUNTERPARTY_PATTERNS: RegExp[] = [
    /\bBLOCK\s+(UPI|CARD|YOUR)\b/i,
    /\bTO\s+BLOCK\b/i,
    /\bCONNECT\s+WITH\s+US\b/i,
    /\bCLARIFICATION\b/i,
    /\bACCESS\s+YOUR\b/i,
    /\bVIEW\s+YOUR\b/i,
    /\bCLICK\s+HERE\b/i,
    /\bOPTION\s*\d/i,
    /\bCALL\s+US\b/i,
    /\bCUSTOMER\s+CARE\b/i,
    /\bUNSUBSCRIBE\b/i,
    /\bMONEY\s+QUOTIENT\b/i,
    /\bDEAR\b/i,
    /\bNOT\s+YOU\b/i,
    /\bHELP\s*LINE\b/i,
    /\bTOLL[\s-]?FREE\b/i,
    /\bYOUR\s+(ACCOUNT|CARD|TRANSACTION|STATEMENT)\b/i,
    // Sentence fragments the old parser stored as payees
    /\bINFORM(ED)?\b/i,
    /\bHAS\s+BEEN\b/i,
    /\bTHANK\s+YOU\b/i,
    /\bPLEASE\b/i,
    /\bWE\s+(ARE|HAVE|WOULD)\b/i,
    /\bREGISTRATION\s+(NUMBER|NO)\b/i,
    /\bPOLICY\s+ISSUANCE\b/i,
    /\b(INR|RS\.?)\s*\d/i,
    /\bBANK\s+A(\/C)?$/i,
    /\bA\/C\b/i,
    /\bACCOUNT\s+(NO|NUMBER)\b/i,
    /\bLOAN\s+ACCOUNT\b/i,
    /https?:\/\/|www\./i,
    /^(UPI|NEFT|IMPS|RTGS|ATM|POS|NA|N\/A|NULL|NONE|UNDEFINED|UNKNOWN|OTHERS?|MERCHANT|BANK|CARD|DEBIT|CREDIT|TRANSFER|PAYMENT|TRANSACTION)$/i,
];

/** True when a parsed counterparty looks like a real merchant / payee name. */
export function isValidCounterparty(value?: string | null): boolean {
    if (!value) return false;
    const s = String(value).replace(/\s+/g, " ").trim();
    if (s.length < 2 || s.length > 60) return false;
    const letters = (s.match(/[A-Za-z\u0900-\u097F]/g) || []).length;
    const digits = (s.match(/\d/g) || []).length;
    if (letters < 2) return false;
    if (digits > letters) return false; // mostly digits (refs, account numbers)
    return !JUNK_COUNTERPARTY_PATTERNS.some((re) => re.test(s));
}

// ---------------------------------------------------------------------------
// Casing
// ---------------------------------------------------------------------------

const KEEP_UPPER = new Set([
    "SBI", "ICICI", "HDFC", "IDFC", "HSBC", "RBL", "IDBI", "PNB", "BOB", "AU", "DBS", "UCO",
    "IOB", "BOI", "CSB", "DCB", "KVB", "TMB", "LIC", "IRCTC", "ONGC", "BSNL", "MTNL", "IOCL",
    "HPCL", "BPCL", "UPI", "ATM", "EMI", "NEFT", "IMPS", "RTGS", "POS", "PVR", "KFC", "BBQ",
    "USA", "UK", "UAE", "AI", "LLC", "LLP", "PVT", "LTD", "INC", "OYO", "MRF", "ITC", "TCS",
]);

/**
 * Title-cases ALL-CAPS or all-lowercase names ("AMAZON PAY INDIA" ->
 * "Amazon Pay India"). Mixed-case input is assumed intentional and kept.
 */
export function prettifyName(value: string): string {
    const s = String(value).replace(/\s+/g, " ").trim();
    if (/[a-z]/.test(s) && /[A-Z]/.test(s)) return s;
    return s
        .split(" ")
        .map((word) => {
            const bare = word.replace(/[^A-Za-z&]/g, "").toUpperCase();
            if (KEEP_UPPER.has(bare)) return word.toUpperCase();
            // Vowel-less short tokens are usually acronyms (e.g. "BPCL", "HDFC").
            if (bare.length >= 3 && bare.length <= 5 && !/[AEIOUY]/.test(bare)) return word.toUpperCase();
            return word
                .toLowerCase()
                .replace(/(^|[\-\/&(.*])([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase());
        })
        .join(" ");
}

function truncate(value: string, max: number): string {
    if (value.length <= max) return value;
    const cut = value.slice(0, max);
    const lastSpace = cut.lastIndexOf(" ");
    return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,.;:\-]+$/, "") + "…";
}

// ---------------------------------------------------------------------------
// Note cleaning + payee extraction
// ---------------------------------------------------------------------------

/** Strips greeting / summary boilerplate that bank emails and SMS start with. */
export function cleanNoteText(note?: string | null): string {
    if (!note) return "";
    let s = String(note).replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
    // Leading date such as "15-12-2026", "15/12/26" or "2026-12-15"
    s = s.replace(/^\(?\d{1,4}[-\/.]\d{1,2}[-\/.]\d{2,4}\)?[,:]?\s*/, "");
    // "Dear Customer," / "Dear <Name>,"
    s = s.replace(/^Dear\s+[^,.!:]{0,60}[,.!:]\s*/i, "");
    // "Here's the summary of your (Axis Bank Credit Card )transaction:"
    s = s.replace(/^Here['’`]?s\s+(?:the|a)\s+summary\s+of\s+your\s+(?:[A-Za-z&.]+\s+){0,6}?transaction\s*:?\s*/i, "");
    s = s.replace(/^Greetings\s+from\s+[^.!]{0,40}[.!]\s*/i, "");
    s = s.replace(/^Thank\s+you\s+for\s+(?:using|banking\s+with)\s+[^.!]{0,60}[.!]\s*/i, "");
    return s.trim();
}

// Words that start the next field of a structured bank email / SMS.
const FIELD_STOP =
    /\s+(?:Axis\s+Bank|Card\s+No|Credit\s+Card|Debit\s+Card|Date(?:\s*&\s*Time)?|Time|Available|Avl|Total|Transaction|Txn|Ref(?:erence)?|Amount|Account|A\/c|Balance|If\s|Not\s+you|Call|Click|To\s+block|Info)\b/i;

function cutAtNextField(value: string): string {
    let v = value;
    const stop = v.search(FIELD_STOP);
    if (stop > 0) v = v.slice(0, stop);
    v = v.split(/[|;\n]/)[0];
    return v.replace(/[\s.,;:\-|]+$/, "").trim();
}

/**
 * Pulls a payee out of a raw message: "Merchant Name: X" (card emails) or
 * "UPI/P2A/<ref>/<NAME>" / "UPI/P2M/<ref>/<NAME>" (UPI debits).
 */
export function extractPayeeFromNote(note?: string | null): string | null {
    if (!note) return null;
    const text = String(note).replace(/\s+/g, " ");

    const merchant = text.match(/Merchant\s*Name\s*[:\-]\s*(.+)/i);
    if (merchant) {
        const v = cutAtNextField(merchant[1]).slice(0, 50);
        if (isValidCounterparty(v)) return prettifyName(v);
    }

    const upi = text.match(/UPI\/(?:P2A|P2M)\/[^\/\s]*\/([^\/]+)/i);
    if (upi) {
        const v = cutAtNextField(upi[1]).slice(0, 50);
        if (isValidCounterparty(v)) return prettifyName(v);
    }

    return null;
}

function looksLikeRawMessage(value: string): boolean {
    return (
        value.length > 80 ||
        /^\(?\d{1,4}[-\/.]\d{1,2}[-\/.]\d{2,4}\b/.test(value) ||
        /\bDear\b/i.test(value) ||
        /summary\s+of\s+your/i.test(value)
    );
}

const GENERIC_CATEGORIES = /^(other|others|uncategori[sz]ed|general|misc|miscellaneous|unknown)$/i;

function fallbackLabel(tx: TxDisplayInput): string {
    const cat = (tx.category || "").trim();
    if (cat && !GENERIC_CATEGORIES.test(cat)) return cat;
    return tx.kind === "income" ? "Income" : "Expense";
}

/**
 * Clean, human title for a transaction row:
 *   user-set title > valid counterparty > payee found in the note >
 *   cleaned + truncated note > category / "Expense".
 */
export function getTxTitle(tx: TxDisplayInput): string {
    const note = (tx.note || "").trim();
    const title = (tx.title || "").trim();

    if (title && title !== note && !looksLikeRawMessage(title)) return title;

    if (isValidCounterparty(tx.counterparty)) return prettifyName(tx.counterparty as string);

    const sourceMerchant = tx.sourceRecord?.merchant;
    if (isValidCounterparty(sourceMerchant)) return prettifyName(sourceMerchant as string);

    const raw = title || note;
    if (!raw) return fallbackLabel(tx);

    const payee = extractPayeeFromNote(raw);
    if (payee) return payee;

    // The amount is shown separately, so drop a leading "Amount Debited: INR 100.00".
    const cleaned = cleanNoteText(raw)
        .replace(/^(?:Transaction\s+)?Amount(?:\s+(?:Debited|Credited|Spent|Paid|Received))?\s*:?\s*(?:INR|Rs\.?|₹)\s*[\d,]+(?:\.\d+)?\s*/i, "")
        .trim();

    // What is left of a structured email ("Account Number: XX12 Date & Time: ...")
    // is not a description; use a neutral label instead.
    if (!cleaned || /^[A-Z][A-Za-z .&\/]{1,30}:/.test(cleaned)) return fallbackLabel(tx);

    return truncate(cleaned, 48);
}

// ---------------------------------------------------------------------------
// Instrument / card helpers
// ---------------------------------------------------------------------------

/** Last four digits of a card/account, or null when not actually known. */
export function normalizeLast4(value?: string | null): string | null {
    if (!value) return null;
    const digits = String(value).replace(/\D/g, "");
    return digits.length >= 4 ? digits.slice(-4) : null;
}

/** "Credit Card" / "Debit Card" when the type is actually known, else null. */
export function normalizeCardKind(...values: (string | null | undefined)[]): "Credit Card" | "Debit Card" | null {
    for (const v of values) {
        if (!v) continue;
        if (/credit/i.test(v)) return "Credit Card";
        if (/debit/i.test(v)) return "Debit Card";
    }
    return null;
}

/** "Axis Bank" -> "Axis", "HDFC BANK LTD" -> "HDFC", "State Bank of India" -> "SBI". */
export function shortBankName(value?: string | null): string {
    if (!value) return "";
    const s = String(value).replace(/\s+/g, " ").trim();
    if (/state\s+bank\s+of\s+india/i.test(s)) return "SBI";
    const stripped = s.replace(/\s+bank(?:\s+(?:ltd|limited))?\.?$/i, "").replace(/\s+(?:ltd|limited)\.?$/i, "").trim();
    return prettifyName(stripped || s);
}

function prettyInstrument(value: string): string {
    const v = value.trim();
    if (/^net\s*-?\s*banking$/i.test(v)) return "Net Banking";
    if (/^(imps|neft|rtgs|atm|upi|pos|nach|ecs)$/i.test(v)) return v.toUpperCase();
    return prettifyName(v);
}

/**
 * Secondary "paid with" text, e.g. "Axis Credit Card ••4777", "UPI · HDFC".
 * Returns null when nothing about the instrument is known.
 */
export function getInstrumentLabel(tx: TxDisplayInput): string | null {
    const bank = shortBankName(tx.issuerBank);
    const inst = (tx.instrument || "").trim();
    const last4 = normalizeLast4(tx.cardLast4);
    const cardKind = normalizeCardKind(tx.cardType, inst);
    const isUpi = /upi/i.test(inst);
    const isCard = !isUpi && (cardKind !== null || /card/i.test(inst) || (!!last4 && !inst));

    if (isCard) {
        const label = [bank, cardKind || "Card"].filter(Boolean).join(" ");
        return last4 ? `${label} ••${last4}` : label;
    }
    if (isUpi) return bank ? `UPI · ${bank}` : "UPI";
    if (inst && !/^(unknown|other|n\/a|na)$/i.test(inst)) {
        const i = prettyInstrument(inst);
        return bank ? `${bank} ${i}` : i;
    }
    return bank || null;
}

export interface CardSummaryInput {
    last4?: string | null;
    cardType?: string | null;
}

/**
 * Collapses the per-transaction card list (which contains "XXXX" / "Unknown"
 * placeholders and the same card under several type spellings) into the
 * distinct cards we actually know about.
 */
export function summarizeCards<T extends CardSummaryInput>(
    cards: T[]
): { cards: (T & { last4: string; cardType: string })[]; typeLabel: string } {
    const byLast4 = new Map<string, T & { last4: string; cardType: string }>();
    const kinds = new Set<string>();

    for (const c of cards || []) {
        const kind = normalizeCardKind(c.cardType);
        if (kind) kinds.add(kind);
        const l4 = normalizeLast4(c.last4);
        if (!l4) continue;
        const existing = byLast4.get(l4);
        if (!existing) byLast4.set(l4, { ...c, last4: l4, cardType: kind || "" });
        else if (!existing.cardType && kind) existing.cardType = kind;
    }

    const distinct = Array.from(byLast4.values());
    let typeLabel = "";
    if (distinct.length > 1) typeLabel = `${distinct.length} cards`;
    else if (distinct.length === 1) typeLabel = distinct[0].cardType;
    else if (kinds.size === 1) typeLabel = Array.from(kinds)[0];

    return { cards: distinct, typeLabel };
}

// ---------------------------------------------------------------------------
// Amount / foreign currency
// ---------------------------------------------------------------------------

export interface AmountView {
    /** Main amount text, e.g. "-₹1,480.5", "≈ -₹1,480.5" or "-17.70" (unconverted). */
    text: string;
    /** Original foreign amount, e.g. "USD 17.70". */
    original?: string;
    /** True when the INR figure is an estimate from a conversion rate. */
    approx: boolean;
    /** True when the stored amount is a foreign amount that was never converted to INR. */
    foreignUnconverted: boolean;
}

/** Indian-grouped number; whole numbers without decimals, otherwise exactly 2. */
export function formatInr(n: number): string {
    const r = Math.round((Number(n) || 0) * 100) / 100;
    return Number.isInteger(r)
        ? r.toLocaleString("en-IN")
        : r.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
const formatForeign = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Amount text for a transaction, honest about foreign currency:
 *  - fx with a real ISO code: "≈ ₹1,480" (when inrEstimated) + original "USD 17.70"
 *  - legacy fx {currency:'FX'} whose amount equals the stored amount: the stored
 *    number was never converted, so it is shown without a ₹ sign.
 */
export function getAmountView(tx: TxDisplayInput, sign: "+" | "-" | "" = ""): AmountView {
    const amount = Number(tx.amount) || 0;
    const fx = tx.fx && typeof tx.fx === "object" ? tx.fx : null;

    if (fx) {
        const currency = String(fx.currency || "").trim().toUpperCase();
        const fxAmount = typeof fx.amount === "number" ? fx.amount : parseFloat(fx.amount);
        const hasFxAmount = Number.isFinite(fxAmount);
        const sameAsStored = hasFxAmount && Math.abs(fxAmount - amount) < 0.005;

        if (/^[A-Z]{3}$/.test(currency) && currency !== "INR") {
            const neverConverted = sameAsStored && fx.rate == null && fx.inrEstimated == null;
            if (neverConverted) {
                return {
                    text: `${sign}${currency} ${formatForeign(amount)}`,
                    approx: false,
                    foreignUnconverted: true,
                };
            }
            const approx = fx.inrEstimated === true;
            return {
                text: `${approx ? "≈ " : ""}${sign}₹${formatInr(amount)}`,
                original: hasFxAmount ? `${currency} ${formatForeign(fxAmount)}` : undefined,
                approx,
                foreignUnconverted: false,
            };
        }

        if (currency === "FX" || currency === "") {
            if (!hasFxAmount || sameAsStored) {
                return { text: `${sign}${formatForeign(amount)}`, approx: false, foreignUnconverted: true };
            }
            return {
                text: `${sign}₹${formatInr(amount)}`,
                original: `${formatForeign(fxAmount)} (foreign)`,
                approx: false,
                foreignUnconverted: false,
            };
        }
    }

    return { text: `${sign}₹${formatInr(amount)}`, approx: false, foreignUnconverted: false };
}

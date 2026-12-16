/**
 * GST Report → "Export PDFs (ZIP)" button: every bill of the current selection
 * as a PDF (same layout as its Print button) in one ZIP, with a register file.
 * Works like the button of the same name on Worklist → Invoices.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Loader2 } from 'lucide-react';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { fetchInvoiceBranding } from '../services/invoiceTemplateService';
import { logAudit, type AuditModule } from '../utils/auditLog';
import { exportGstBillsZip, type ZipBill, type ZipRegisterBuilder } from '../utils/gstInvoiceZip';

/** Above this many bills the user is asked first: each PDF takes a moment to draw. */
const CONFIRM_ABOVE = 300;

interface Props {
    /** The bills to export, read when the button is pressed. */
    getBills: () => ZipBill[];
    /** How many bills that is, for the disabled state. */
    count: number;
    /** 'December 2026' — written in the audit log. */
    periodLabel: string;
    /** ZIP file name without the extension. */
    fileBase: string;
    registers?: ZipRegisterBuilder;
    auditModule: AuditModule;
    disabled?: boolean;
}

export default function GstInvoiceZipButton({ getBills, count, periodLabel, fileBase, registers, auditModule, disabled }: Props) {
    const { t } = useTranslation();
    const T = (key: string, options?: Record<string, unknown>) => t(`gst_reports.reg.${key}`, options) as string;
    const { tenantId, currentUser, userName, userRole } = useAuth();
    const { showToast } = useToast();
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

    // Same rule as Worklist → Invoices: a retailer login never exports the seller's bills.
    if (userRole === 'retailer') return null;

    const run = async () => {
        if (!tenantId || progress) return;
        const bills = getBills();
        if (bills.length === 0) { showToast(T('zip_none'), 'error'); return; }
        if (bills.length > CONFIRM_ABOVE && !window.confirm(T('zip_confirm', { n: bills.length }))) return;
        setProgress({ done: 0, total: bills.length });
        try {
            const branding = await fetchInvoiceBranding(tenantId);
            const res = await exportGstBillsZip({
                bills, branding, fileBase, registers,
                onProgress: (done, total) => setProgress({ done, total }),
            });
            logAudit({
                db, tenantId, userId: currentUser?.uid || '', userName: userName || currentUser?.email || 'Unknown', userRole: userRole || 'unknown',
                module: auditModule, action: 'Export', entityName: `${res.count} bill(s)`,
                description: `GST Report: exported ${res.count} bill PDF(s) for ${periodLabel} (${res.fileName})`,
            });
            if (res.failed.length) showToast(T('zip_some_failed', { n: res.count, list: res.failed.join(', ') }), 'error', 9000);
            else showToast(T('zip_done', { n: res.count }), 'success');
        } catch (error) {
            console.error('GST bill PDF export failed', error);
            showToast(T('export_failed'), 'error');
        } finally {
            setProgress(null);
        }
    };

    return (
        <button type="button" className="sr-export-btn sr-export-btn--solid" onClick={run}
            disabled={disabled || !!progress || count === 0} title={T('zip_title')}>
            {progress
                ? <><Loader2 size={16} className="gstreg-spin" /> {T('zip_progress', { done: progress.done, total: progress.total })}</>
                : <><Download size={16} /> {T('export_zip')}</>}
        </button>
    );
}

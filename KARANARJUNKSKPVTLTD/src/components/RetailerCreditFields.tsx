import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import type { CreditLimitType } from '../utils/retailerCreditLimit';

/**
 * Credit Limit (₹) + Credit Limit Type fields for a B2B retailer.
 * Shared by Onboard New Retailer and Admin → Edit Retailer Details so the two
 * forms stay identical. Pure UI: validation lives in utils/retailerCreditLimit.
 */
export default function RetailerCreditFields({
    idPrefix, limit, type, error, onLimitChange, onTypeChange,
}: {
    idPrefix: string;
    limit: string;
    type: CreditLimitType;
    error?: string | null;
    onLimitChange: (value: string) => void;
    onTypeChange: (value: CreditLimitType) => void;
}) {
    const { t } = useTranslation();
    const noLimit = limit.trim() === '';
    return (
        <div style={{ border: '1px solid var(--surface-border)', borderRadius: '10px', padding: '1rem 1rem 0.75rem', marginBottom: '1.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600, marginBottom: '0.75rem', color: 'var(--text-primary)' }}>
                <ShieldCheck size={16} color="var(--primary-light)" /> {t('onboarding.credit_settings')}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                <div className="input-group" style={{ marginBottom: 0 }}>
                    <label htmlFor={`${idPrefix}-creditLimit`}>{t('onboarding.credit_limit')}</label>
                    <input
                        type="text"
                        inputMode="decimal"
                        id={`${idPrefix}-creditLimit`}
                        name="creditLimit"
                        className="input-field"
                        placeholder={t('onboarding.credit_limit_placeholder')}
                        value={limit}
                        onChange={e => onLimitChange(e.target.value)}
                        aria-invalid={!!error}
                        aria-describedby={`${idPrefix}-creditHelp`}
                    />
                    {error && (
                        <span style={{ color: 'var(--danger)', fontSize: '0.8rem', display: 'block' }}>{error}</span>
                    )}
                </div>
                <div className="input-group" style={{ marginBottom: 0 }}>
                    <label htmlFor={`${idPrefix}-creditLimitType`}>{t('onboarding.credit_limit_type')}</label>
                    <select
                        id={`${idPrefix}-creditLimitType`}
                        name="creditLimitType"
                        className="input-field"
                        value={type}
                        disabled={noLimit}
                        onChange={e => onTypeChange(e.target.value === 'soft' ? 'soft' : 'hard')}
                        style={{ cursor: noLimit ? 'not-allowed' : 'pointer', appearance: 'auto', opacity: noLimit ? 0.6 : 1 }}
                    >
                        <option value="hard">{t('onboarding.credit_limit_hard')}</option>
                        <option value="soft">{t('onboarding.credit_limit_soft')}</option>
                    </select>
                </div>
            </div>
            <div id={`${idPrefix}-creditHelp`} style={{ fontSize: '0.78rem', color: 'var(--text-tertiary)', lineHeight: 1.5, marginTop: '0.6rem' }}>
                <div>{t('onboarding.credit_limit_help')}</div>
                <div>• {t('onboarding.credit_limit_hard_help')}</div>
                <div>• {t('onboarding.credit_limit_soft_help')}</div>
            </div>
        </div>
    );
}

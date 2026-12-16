import { describe, expect, it } from 'vitest';
import { billTaxMode, explicitTaxMode, matchesTaxMode } from './taxMode';

describe('explicitTaxMode', () => {
    it('reads a saved mode in any spelling', () => {
        expect(explicitTaxMode({ taxMode: 'gst' })).toBe('gst');
        expect(explicitTaxMode({ taxMode: ' GST ' })).toBe('gst');
        expect(explicitTaxMode({ taxMode: 'non_gst' })).toBe('non_gst');
        expect(explicitTaxMode({ taxMode: 'Non-GST' })).toBe('non_gst');
        expect(explicitTaxMode({ taxMode: 'Bill of Supply' })).toBe('non_gst');
    });

    it('is null when nothing usable was saved', () => {
        expect(explicitTaxMode({})).toBeNull();
        expect(explicitTaxMode({ taxMode: '' })).toBeNull();
        expect(explicitTaxMode({ taxMode: 'something else' })).toBeNull();
        expect(explicitTaxMode(null)).toBeNull();
    });
});

describe('billTaxMode', () => {
    it('derives the mode from the tax charged when none is saved', () => {
        expect(billTaxMode({}, 12.5)).toBe('gst');
        expect(billTaxMode({}, 0)).toBe('non_gst');
        expect(billTaxMode({}, 0.004)).toBe('non_gst'); // rounding dust is not tax
    });

    it('lets a saved mode win over the tax charged', () => {
        expect(billTaxMode({ taxMode: 'gst' }, 0)).toBe('gst');         // GST firm, exempt goods only
        expect(billTaxMode({ taxMode: 'non_gst' }, 50)).toBe('non_gst');
    });
});

describe('matchesTaxMode', () => {
    it('passes everything for "all" and only the same mode otherwise', () => {
        expect(matchesTaxMode('gst', 'all')).toBe(true);
        expect(matchesTaxMode('non_gst', 'all')).toBe(true);
        expect(matchesTaxMode('gst', 'gst')).toBe(true);
        expect(matchesTaxMode('gst', 'non_gst')).toBe(false);
    });
});

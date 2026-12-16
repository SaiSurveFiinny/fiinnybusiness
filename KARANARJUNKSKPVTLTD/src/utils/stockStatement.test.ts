import { describe, expect, it } from 'vitest';
import {
    buildStockStatement, filterStockLines, formatExpiry, groupStockBySupplier, groupStockByTax, stockStatementTables, stockTotals,
    type StatementBatch, type StatementProduct, type StatementSource,
} from './stockStatement';

const product = (id: string, data: StatementProduct): StatementSource<StatementProduct> => ({ id, data });
const batch = (id: string, data: StatementBatch): StatementSource<StatementBatch> => ({ id, data });

const PRODUCTS = [
    product('urea', { name: 'Urea 45kg', type: 'Fertilizer', gstPct: 5, purchasePrice: 250, baseUnit: 'bag' }),
    product('pest', { name: 'Pesticide 1L', type: 'Pesticide', gstPct: 18, purchasePrice: 900 }),
    product('seed', { name: 'Hybrid Seed', type: 'Seed', gstPct: 0, purchasePrice: 400 }),
    product('micro', { name: 'Micronutrient', type: 'Fertilizer', purchasePrice: 120, loosePieces: 4, quantity: 2, boxCapacity: 10 }),
    product('gone', { name: 'Deleted product', gstPct: 5, purchasePrice: 10, deleted: true }),
];

const BATCHES = [
    batch('b1', { productId: 'urea', batchNumber: 'U-01', quantity: 100, purchaseRate: 240, supplier: 'IFFCO  Depot', expiryDate: '2027-06-30', unit: 'bag' }),
    batch('b2', { productId: 'urea', batchNumber: 'U-02', quantity: 50, purchaseRate: 260, supplier: 'iffco depot' }),
    batch('b3', { productId: 'pest', batchNumber: 'P-01', quantity: 10, purchaseRate: 1000, supplier: 'Bayer Agencies' }),
    batch('b4', { productId: 'pest', batchNumber: 'P-02', quantity: 0, purchaseRate: 950, supplier: 'Bayer Agencies' }),
    batch('b5', { productId: 'seed', batchNumber: 'S-01', quantity: 20, purchaseRate: 0, supplier: '' }),
    batch('b6', { productId: 'gone', batchNumber: 'G-01', quantity: 5, purchaseRate: 10, supplier: 'Bayer Agencies' }),
    batch('b7', { productId: 'no-such-product', batchNumber: 'X-01', quantity: 9, purchaseRate: 10 }),
];

const statement = buildStockStatement(PRODUCTS, BATCHES);
const inStock = filterStockLines(statement.lines);

describe('buildStockStatement', () => {
    it('makes one line per batch and values it at the batch purchase rate, before GST', () => {
        const u1 = statement.lines.find(l => l.key === 'b:b1')!;
        expect(u1).toMatchObject({ productName: 'Urea 45kg', batchNumber: 'U-01', supplier: 'IFFCO Depot', unit: 'bag', qty: 100, rate: 240, value: 24000, gstRate: 5, gst: 1200, valueWithGst: 25200 });
    });

    it('uses the product stock and purchase price when a product has no batch records', () => {
        const micro = statement.lines.find(l => l.productId === 'micro')!;
        // 4 loose + 2 boxes × 10 = 24 pieces at ₹120
        expect(micro).toMatchObject({ key: 'p:micro', batchNumber: '', supplier: '', qty: 24, rate: 120, value: 2880, gstRate: null, gst: 0 });
    });

    it('leaves out deleted products and batches of products that no longer exist', () => {
        expect(statement.lines.some(l => l.productId === 'gone' || l.productId === 'no-such-product')).toBe(false);
    });

    it('flags stock that has no purchase rate saved, the way the Stock Report values it (₹0)', () => {
        expect(statement.rateMissing.map(l => l.key)).toEqual(['b:b5']);
        expect(statement.lines.find(l => l.key === 'b:b5')!.value).toBe(0);
    });

    it('totals every line', () => {
        // urea 24000 + 13000, pesticide 10000, seed 0, micronutrient 2880
        expect(statement.totals).toMatchObject({ products: 4, batches: 5, qty: 204, value: 49880 });
        // GST: urea 5% of 37000 = 1850, pesticide 18% of 10000 = 1800
        expect(statement.totals.gst).toBe(3650);
        expect(statement.totals.valueWithGst).toBe(53530);
    });
});

describe('filterStockLines', () => {
    it('hides lines with no stock unless asked', () => {
        expect(inStock.some(l => l.key === 'b:b4')).toBe(false);
        expect(filterStockLines(statement.lines, { includeZero: true }).some(l => l.key === 'b:b4')).toBe(true);
    });

    it('searches product, category, batch number and supplier', () => {
        expect(filterStockLines(statement.lines, { search: 'iffco' }).map(l => l.key)).toEqual(['b:b1', 'b:b2']);
        expect(filterStockLines(statement.lines, { search: 'p-01' }).map(l => l.key)).toEqual(['b:b3']);
        expect(filterStockLines(statement.lines, { search: 'fertilizer' }).map(l => l.productId)).toEqual(['micro', 'urea', 'urea']);
    });
});

describe('groupStockByTax', () => {
    const groups = groupStockByTax(inStock);

    it('gives one group per GST %, lowest first, with "not set" last', () => {
        expect(groups.map(g => g.rate)).toEqual([0, 5, 18, null]);
    });

    it('adds up each rate and its products', () => {
        const five = groups.find(g => g.rate === 5)!;
        expect(five).toMatchObject({ products: 1, batches: 2, qty: 150, value: 37000, gst: 1850, valueWithGst: 38850 });
        // The product row carries the average purchase rate of the stock on hand.
        expect(five.productRows).toEqual([expect.objectContaining({ productName: 'Urea 45kg', batches: 2, qty: 150, rate: 246.67, value: 37000 })]);
    });

    it('counts no batches for a product that is not batch-tracked', () => {
        expect(groups.find(g => g.rate === null)!.productRows).toEqual([expect.objectContaining({ productName: 'Micronutrient', batches: 0, qty: 24, rate: 120 })]);
    });

    it('adds up to the statement total', () => {
        const total = stockTotals(inStock);
        expect(groups.reduce((s, g) => s + g.value, 0)).toBe(total.value);
        expect(groups.reduce((s, g) => s + g.gst, 0)).toBe(total.gst);
    });
});

describe('groupStockBySupplier', () => {
    const groups = groupStockBySupplier(inStock);

    it('merges spellings that differ only in case and spacing, A to Z, no-supplier last', () => {
        expect(groups.map(g => g.supplier)).toEqual(['Bayer Agencies', 'IFFCO Depot', '']);
    });

    it('adds up each supplier', () => {
        expect(groups[1]).toMatchObject({ products: 1, batches: 2, qty: 150, value: 37000 });
        // Seed batch with no supplier + the product with no batch records.
        expect(groups[2]).toMatchObject({ products: 2, batches: 1, qty: 44, value: 2880 });
    });
});

describe('formatExpiry', () => {
    it('prints a saved date, and leaves anything else as it was typed', () => {
        expect(formatExpiry('2027-06-30')).toMatch(/30 Jun.* 2027/);
        expect(formatExpiry('06/2027')).toBe('06/2027');
        expect(formatExpiry('')).toBe('');
    });
});

describe('stockStatementTables', () => {
    it('builds a summary and a detail table whose rows line up with their headings', () => {
        for (const view of ['tax', 'supplier'] as const) {
            const groups = view === 'tax' ? groupStockByTax(inStock) : groupStockBySupplier(inStock);
            const tables = stockStatementTables(view, groups, stockTotals(inStock));
            expect(tables).toHaveLength(2);
            for (const t of tables) {
                expect(t.weights).toHaveLength(t.head.length);
                expect(t.foot).toHaveLength(t.head.length);
                for (const row of t.body) expect(row).toHaveLength(t.head.length);
            }
        }
    });

    it('names the groups that have no rate or no supplier', () => {
        const tax = stockStatementTables('tax', groupStockByTax(inStock), stockTotals(inStock));
        expect(tax[0].body.map(r => r[0])).toEqual(['0%', '5%', '18%', 'GST % not set']);
        const sup = stockStatementTables('supplier', groupStockBySupplier(inStock), stockTotals(inStock));
        expect(sup[0].body.map(r => r[0])).toEqual(['Bayer Agencies', 'IFFCO Depot', 'No supplier recorded']);
        expect(sup[0].foot).toEqual(['TOTAL', 4, 4, 204, 49880, 3650, 53530]);
    });
});

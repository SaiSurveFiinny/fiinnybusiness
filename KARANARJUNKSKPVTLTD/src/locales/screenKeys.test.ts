import { describe, expect, it } from 'vitest';
import en from './en/translation.json';
import hi from './hi/translation.json';
import mr from './mr/translation.json';

// Screens whose text is fully translated: every language must have the same keys,
// and each text must use the same {{values}}, or a label would show blank or raw.
type Dict = { [key: string]: string | Dict };
const SCREENS = ['stock_statement', 'creditNote', 'debitNote'] as const;

const flat = (d: Dict, prefix = ''): Record<string, string> => Object.assign({}, ...Object.entries(d).map(([k, v]) =>
    (typeof v === 'string' ? { [prefix + k]: v } : flat(v, `${prefix}${k}.`))));
const vars = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map(m => m[1]).sort();

describe.each(SCREENS)('%s translations', screen => {
    const base = flat((en as unknown as Record<string, Dict>)[screen]);
    it.each([['hi', hi], ['mr', mr]] as const)('has every key, with the same values, in %s', (_, lang) => {
        const other = flat((lang as unknown as Record<string, Dict>)[screen]);
        expect(Object.keys(other).sort()).toEqual(Object.keys(base).sort());
        for (const key of Object.keys(base)) expect([key, vars(other[key])]).toEqual([key, vars(base[key])]);
    });
});

// Firestore rules tests for the field-sales module (day sessions, visits, leads,
// attendance, expenses). Run with `npm run test:rules` (Firestore emulator; Java).
//
// The guarantees under test:
//   - a business never sees another business's sales data (tenant isolation);
//   - a rep sees and writes only their own records, never a teammate's;
//   - the business's admins/analysts see their whole team;
//   - a rep cannot approve their own expense or edit a closed day.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import {
    assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
    collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where,
} from 'firebase/firestore';

let env: RulesTestEnvironment;

const A = 'tenant_agri';   // e.g. Agri Mass
const B = 'tenant_other';  // another customer business

const USERS: Record<string, Record<string, unknown>> = {
    agriAdmin:   { role: 'admin', tenantId: A },
    agriAnalyst: { role: 'analyst', tenantId: A },
    agriShop:    { role: 'shopkeeper', tenantId: A },
    rep1:        { role: 'sales', tenantId: A },
    rep2:        { role: 'sales', tenantId: A },
    otherAdmin:  { role: 'admin', tenantId: B },
    otherRep:    { role: 'sales', tenantId: B },
    masterAdmin: { role: 'admin', tenantId: 'master' },
    masterRep:   { role: 'sales', tenantId: 'master' },
    noTenantRep: { role: 'sales' },
};

const as = (uid: string) => env.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore();
const tdoc = (db: ReturnType<typeof as>, tid: string, coll: string, id: string) =>
    tid === 'master' ? doc(db, coll, id) : doc(db, 'tenants', tid, coll, id);
const tcoll = (db: ReturnType<typeof as>, tid: string, coll: string) =>
    tid === 'master' ? collection(db, coll) : collection(db, 'tenants', tid, coll);

beforeAll(async () => {
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':');
    env = await initializeTestEnvironment({
        projectId: 'demo-erp-rules',
        firestore: {
            rules: readFileSync(process.env.RULES_FILE ?? resolve(__dirname, '../../firestore.rules'), 'utf8'),
            host,
            port: Number(port),
        },
    });
});

afterAll(async () => { await env?.cleanup(); });

beforeEach(async () => {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        for (const [uid, data] of Object.entries(USERS)) await setDoc(doc(db, 'users', uid), data);
        const seed = (tid: string, coll: string, id: string, data: Record<string, unknown>) =>
            setDoc(tdoc(db, tid, coll, id), data);
        await seed(A, 'salesDaySessions', 's1', { salesExecutiveId: 'rep1', status: 'open', dateKey: '2026-12-22' });
        await seed(A, 'salesDaySessions', 's1closed', { salesExecutiveId: 'rep1', status: 'closed', dateKey: '2026-12-21' });
        await seed(A, 'salesDaySessions', 's2', { salesExecutiveId: 'rep2', status: 'open', dateKey: '2026-12-22' });
        await seed(A, 'salesVisits', 'v1', { salesExecutiveId: 'rep1', partyName: 'Shop 1' });
        await seed(A, 'salesVisits', 'v2', { salesExecutiveId: 'rep2', partyName: 'Shop 2' });
        await seed(A, 'salesLeads', 'l1', { salesExecutiveId: 'rep1', name: 'Lead 1', active: true });
        await seed(A, 'salesExpenses', 'e1', { salesExecutiveId: 'rep1', amount: 200, status: 'pending' });
        await seed(A, 'salesExpenses', 'e1ok', { salesExecutiveId: 'rep1', amount: 300, status: 'approved' });
        await seed(A, 'salesAttendance', 'rep1_2026-12-22', { salesExecutiveId: 'rep1', dateKey: '2026-12-22', status: 'present' });
        await seed(B, 'salesDaySessions', 'sb', { salesExecutiveId: 'otherRep', status: 'open' });
        await seed(B, 'salesVisits', 'vb', { salesExecutiveId: 'otherRep', partyName: 'Other shop' });
        await seed('master', 'salesVisits', 'vm', { salesExecutiveId: 'masterRep', partyName: 'Master shop' });
    });
});

describe('a business never sees another business\'s sales data', () => {
    it('another business\'s admin cannot read or list this team\'s records', async () => {
        await assertFails(getDoc(tdoc(as('otherAdmin'), A, 'salesVisits', 'v1')));
        await assertFails(getDocs(tcoll(as('otherAdmin'), A, 'salesVisits')));
        await assertFails(getDocs(tcoll(as('otherAdmin'), A, 'salesDaySessions')));
    });
    it('a rep cannot read another business\'s records, even ones filed under their own uid', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(tdoc(ctx.firestore(), B, 'salesVisits', 'planted'), { salesExecutiveId: 'rep1' });
        });
        await assertFails(getDoc(tdoc(as('rep1'), B, 'salesVisits', 'planted')));
        await assertFails(getDocs(query(tcoll(as('rep1'), B, 'salesVisits'), where('salesExecutiveId', '==', 'rep1'))));
    });
    it('a rep cannot write into another business', async () => {
        await assertFails(setDoc(tdoc(as('rep1'), B, 'salesVisits', 'x'), { salesExecutiveId: 'rep1' }));
        await assertFails(setDoc(tdoc(as('rep1'), B, 'salesDaySessions', 'x'), { salesExecutiveId: 'rep1', status: 'open' }));
    });
    it('a tenant admin cannot read the master tenant\'s root sales data, nor the reverse', async () => {
        await assertFails(getDoc(tdoc(as('agriAdmin'), 'master', 'salesVisits', 'vm')));
        await assertFails(getDoc(tdoc(as('masterAdmin'), A, 'salesVisits', 'v1')));
        await assertSucceeds(getDoc(tdoc(as('masterAdmin'), 'master', 'salesVisits', 'vm')));
    });
    it('a sales user with no tenant holds no access', async () => {
        await assertFails(getDoc(tdoc(as('noTenantRep'), A, 'salesVisits', 'v1')));
        await assertFails(setDoc(tdoc(as('noTenantRep'), A, 'salesVisits', 'x'), { salesExecutiveId: 'noTenantRep' }));
    });
    it('a manager cannot assign a lead to another business\'s rep', async () => {
        await assertFails(setDoc(tdoc(as('agriAdmin'), A, 'salesLeads', 'x'), { salesExecutiveId: 'otherRep', name: 'L' }));
    });
});

describe('a rep sees only their own work', () => {
    it('reads own records and lists them with an owner filter', async () => {
        await assertSucceeds(getDoc(tdoc(as('rep1'), A, 'salesVisits', 'v1')));
        await assertSucceeds(getDocs(query(tcoll(as('rep1'), A, 'salesVisits'), where('salesExecutiveId', '==', 'rep1'))));
        await assertSucceeds(getDocs(query(tcoll(as('rep1'), A, 'salesDaySessions'), where('salesExecutiveId', '==', 'rep1'))));
    });
    it('the app\'s own query shape (owner + month list) is allowed for self, denied for a teammate', async () => {
        const months = ['2026-11', '2026-12'];
        await assertSucceeds(getDocs(query(tcoll(as('rep1'), A, 'salesVisits'),
            where('salesExecutiveId', '==', 'rep1'), where('monthKey', 'in', months))));
        await assertFails(getDocs(query(tcoll(as('rep1'), A, 'salesVisits'),
            where('salesExecutiveId', '==', 'rep2'), where('monthKey', 'in', months))));
        await assertFails(getDocs(query(tcoll(as('rep1'), A, 'salesVisits'), where('monthKey', 'in', months))));
    });
    it('cannot read a teammate\'s records or list the whole team', async () => {
        await assertFails(getDoc(tdoc(as('rep1'), A, 'salesVisits', 'v2')));
        await assertFails(getDoc(tdoc(as('rep1'), A, 'salesDaySessions', 's2')));
        await assertFails(getDocs(tcoll(as('rep1'), A, 'salesVisits')));
        await assertFails(getDocs(query(tcoll(as('rep1'), A, 'salesVisits'), where('salesExecutiveId', '==', 'rep2'))));
    });
    it('cannot file records under a teammate or take over a teammate\'s record', async () => {
        await assertFails(setDoc(tdoc(as('rep1'), A, 'salesVisits', 'x'), { salesExecutiveId: 'rep2' }));
        await assertFails(updateDoc(tdoc(as('rep1'), A, 'salesVisits', 'v2'), { salesExecutiveId: 'rep1' }));
        await assertFails(updateDoc(tdoc(as('rep1'), A, 'salesVisits', 'v1'), { salesExecutiveId: 'rep2' }));
    });
    it('a shopkeeper of the same business cannot read sales records', async () => {
        await assertFails(getDoc(tdoc(as('agriShop'), A, 'salesVisits', 'v1')));
    });
});

describe('day sessions', () => {
    it('a rep starts a day only as open, and edits it only while open', async () => {
        await assertSucceeds(setDoc(tdoc(as('rep1'), A, 'salesDaySessions', 'n1'), { salesExecutiveId: 'rep1', status: 'open' }));
        await assertFails(setDoc(tdoc(as('rep1'), A, 'salesDaySessions', 'n2'), { salesExecutiveId: 'rep1', status: 'closed' }));
        await assertSucceeds(updateDoc(tdoc(as('rep1'), A, 'salesDaySessions', 's1'), { status: 'closed', distanceKm: 12 }));
        await assertFails(updateDoc(tdoc(as('rep1'), A, 'salesDaySessions', 's1closed'), { distanceKm: 99 }));
    });
    it('a rep closes an earlier day they forgot to end, once', async () => {
        await env.withSecurityRulesDisabled(async (ctx) => {
            await setDoc(tdoc(ctx.firestore(), A, 'salesDaySessions', 'old'), { salesExecutiveId: 'rep1', status: 'open', dateKey: '2026-12-20' });
        });
        const close = { status: 'closed', endedAt: null, endLocation: null, distanceKm: 4 };
        await assertFails(updateDoc(tdoc(as('rep2'), A, 'salesDaySessions', 'old'), close));
        await assertSucceeds(updateDoc(tdoc(as('rep1'), A, 'salesDaySessions', 'old'), close));
        await assertFails(updateDoc(tdoc(as('rep1'), A, 'salesDaySessions', 'old'), { distanceKm: 99 }));
    });
    it('a rep cannot delete a day; a manager can fix or close it', async () => {
        await assertFails(deleteDoc(tdoc(as('rep1'), A, 'salesDaySessions', 's1')));
        await assertSucceeds(updateDoc(tdoc(as('agriAdmin'), A, 'salesDaySessions', 's1closed'), { distanceKm: 15 }));
    });
});

describe('expenses', () => {
    it('a rep files a pending claim and cannot file one pre-approved', async () => {
        await assertSucceeds(setDoc(tdoc(as('rep1'), A, 'salesExpenses', 'n1'), { salesExecutiveId: 'rep1', amount: 50, status: 'pending' }));
        await assertFails(setDoc(tdoc(as('rep1'), A, 'salesExpenses', 'n2'), { salesExecutiveId: 'rep1', amount: 50, status: 'approved' }));
        await assertFails(setDoc(tdoc(as('rep1'), A, 'salesExpenses', 'n3'), { salesExecutiveId: 'rep1', amount: -5, status: 'pending' }));
    });
    it('a rep cannot approve their own claim or edit one already reviewed', async () => {
        await assertFails(updateDoc(tdoc(as('rep1'), A, 'salesExpenses', 'e1'), { status: 'approved' }));
        await assertFails(updateDoc(tdoc(as('rep1'), A, 'salesExpenses', 'e1'), { reviewedBy: 'rep1' }));
        await assertFails(updateDoc(tdoc(as('rep1'), A, 'salesExpenses', 'e1ok'), { amount: 9000 }));
        await assertSucceeds(updateDoc(tdoc(as('rep1'), A, 'salesExpenses', 'e1'), { amount: 250 }));
    });
    it('a manager approves or rejects', async () => {
        await assertSucceeds(updateDoc(tdoc(as('agriAdmin'), A, 'salesExpenses', 'e1'), { status: 'approved', reviewedBy: 'agriAdmin' }));
        await assertFails(updateDoc(tdoc(as('agriAdmin'), A, 'salesExpenses', 'e1ok'), { status: 'paid-out' }));
    });
    it('a rep deletes only their own pending claim', async () => {
        await assertFails(deleteDoc(tdoc(as('rep1'), A, 'salesExpenses', 'e1ok')));
        await assertFails(deleteDoc(tdoc(as('rep2'), A, 'salesExpenses', 'e1')));
        await assertSucceeds(deleteDoc(tdoc(as('rep1'), A, 'salesExpenses', 'e1')));
    });
});

describe('attendance and leads', () => {
    it('attendance ids are uid_date and a rep marks only their own', async () => {
        await assertSucceeds(setDoc(tdoc(as('rep1'), A, 'salesAttendance', 'rep1_2026-12-23'),
            { salesExecutiveId: 'rep1', dateKey: '2026-12-23', status: 'present' }));
        await assertFails(setDoc(tdoc(as('rep1'), A, 'salesAttendance', 'rep2_2026-12-23'),
            { salesExecutiveId: 'rep2', dateKey: '2026-12-23', status: 'present' }));
        await assertFails(setDoc(tdoc(as('rep1'), A, 'salesAttendance', 'whatever'),
            { salesExecutiveId: 'rep1', dateKey: '2026-12-24', status: 'present' }));
        await assertFails(updateDoc(tdoc(as('rep1'), A, 'salesAttendance', 'rep1_2026-12-22'), { status: 'sick' }));
    });
    it('a manager corrects attendance and assigns leads within the business', async () => {
        await assertSucceeds(updateDoc(tdoc(as('agriAnalyst'), A, 'salesAttendance', 'rep1_2026-12-22'), { status: 'half_day' }));
        await assertSucceeds(setDoc(tdoc(as('agriAdmin'), A, 'salesLeads', 'n1'), { salesExecutiveId: 'rep2', name: 'New lead' }));
        await assertSucceeds(updateDoc(tdoc(as('agriAdmin'), A, 'salesLeads', 'l1'), { salesExecutiveId: 'rep2' }));
    });
    it('a rep cannot delete a lead or assign it to a teammate', async () => {
        await assertFails(deleteDoc(tdoc(as('rep1'), A, 'salesLeads', 'l1')));
        await assertFails(updateDoc(tdoc(as('rep1'), A, 'salesLeads', 'l1'), { salesExecutiveId: 'rep2' }));
        await assertSucceeds(updateDoc(tdoc(as('rep1'), A, 'salesLeads', 'l1'), { active: false }));
    });
});

describe('managers see the whole team', () => {
    it('admin and analyst list every rep\'s records in their business', async () => {
        for (const m of ['agriAdmin', 'agriAnalyst']) {
            await assertSucceeds(getDocs(tcoll(as(m), A, 'salesVisits')));
            await assertSucceeds(getDocs(tcoll(as(m), A, 'salesDaySessions')));
            await assertSucceeds(getDocs(tcoll(as(m), A, 'salesExpenses')));
        }
    });
});

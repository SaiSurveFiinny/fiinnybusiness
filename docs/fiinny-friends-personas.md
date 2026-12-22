# Fiinny Friends — personas and the flows they need

Written 2026-12-19 to drive the Friends fixes (app + web). Every flow below is
traced to the personas that need it; P0 flows must work on both the app and
fiinny.com before anything else.

## Personas

| # | Persona | Who / situation | What they need from Fiinny |
|---|---------|-----------------|----------------------------|
| 1 | **Flatmates** | 2–4 people sharing a flat/PG: rent, electricity, Wi-Fi, maid, groceries. One person often pays the whole bill. | Monthly shared bills, uneven shares (bigger room pays more), a clear "who owes whom" at month-end, settle by UPI. |
| 2 | **Couple** | Partners running a household; incomes differ. | Split by agreed ratio, see shared spending without exposing personal expenses, settle occasionally without nagging. |
| 3 | **Trip group** | 4–10 friends on a trip; many payers, many small bills, sometimes foreign currency. | Fast "who paid / for whom" entry, one simplified settle-up at the end (fewest payments), shareable summary. |
| 4 | **Office lunch / chai group** | Same 3–6 colleagues, small daily amounts, rotating payer. | One-tap add, running tab that nets out over weeks, settle rarely. |
| 5 | **Family / friend lender** | Lent ₹20k to a cousin, borrowed from a friend; repaid in parts. | Lent/borrowed with a person, partial repayments, due date + gentle reminder, balance that includes the loan. |
| 6 | **Collector** | One person pays for a turf booking, a gift or a party and collects equal shares. | Split one bill equally across many, tick off who paid back, send reminders with a UPI link. |

## Flows → personas

| Flow | Personas | Priority |
|------|----------|----------|
| A. Add a friend by phone/contacts; the friendship shows on **both** sides (and an invite if they're not on Fiinny) | all | P0 |
| B. Add a split expense: who paid (me / friend), split equal / exact amounts / percent / shares | all | P0 |
| C. Balance per friend + total (owes you / you owe), **identical on both sides** | all | P0 |
| D. Settle up: full or partial, cash or UPI, both sides go to the same balance | all | P0 |
| E. Edit / delete a split updates the friend's copy too | all | P0 |
| F. Friend detail: one history (splits, settlements, loans) with running balance | all | P0 |
| G. Lent / borrowed with a friend, partial repayments, included in that friend's balance | 5 | P1 |
| H. Groups: members, group expenses, simplified settle-up (fewest payments) | 1, 3, 4, 6 | P1 |
| I. Remind a friend (WhatsApp/SMS text with amount + UPI link) | 1, 5, 6 | P1 |
| J. Recurring shared bills (rent, Wi-Fi) | 1, 2 | P2 |
| K. Ratio / income-based default split for a pair | 2 | P2 |
| L. Web parity: friends list, balances, history, add split, settle up on fiinny.com | all | P0 (read) / P1 (write) |

## Rules every flow must respect

- One source of truth for a balance: both people must compute the same number
  from the same records (no one-sided ledgers).
- A settlement is a record, not a deletion: history stays, balance goes to zero.
- Money received from a friend that settles a split is a **settlement**, not
  income; money lent is not an expense.
- Personal expenses (no friend, no group) are never visible to anyone else.

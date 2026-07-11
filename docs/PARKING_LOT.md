# Parking Lot

This file tracks PersFinance items that are intentionally parked for later
design, hardening, or feature work. Parking an item here does not make it part
of the current delivery scope; it keeps the intent visible when planning future
passes.

For the higher-level roadmap, see [ROADMAP.md](ROADMAP.md).

## Data Integrity and Concurrency

### Transfer Concurrency Hardening

Review transfer locking for future multi-user architecture. The Step 2 transfer
service enforces paired create/edit/delete workflows, but a future hardening
pass should evaluate database-level invariants and explicit row locking around
concurrent reconciliation, transfer edits, and transfer deletion.

### Import Duplicate Hardening

Current duplicate detection is application-level preview detection. A
concurrent transaction created after preview can bypass the preview result.

A later import version should recheck duplicates during confirmation under an
account-scoped lock or define an intentional database strategy.

### Payee / Category Normalized Uniqueness

Application matching is case-insensitive, but existing database uniqueness may
be case-sensitive. Review and implement a normalized uniqueness strategy for
Payees and Categories to prevent near-duplicates.

### Local Timezone / Business Date Audit

PersFinance needs a full date/time audit so date-sensitive financial workflows
use the user's local business timezone, specifically `America/Detroit`.

Observed issue:

- At approximately 9:19 PM Detroit time on July 4, the app appeared to treat
  the current date as July 5.
- This suggests some workflows may be using UTC instead of the local business
  date.

Audit and fix areas:

- Transaction default dates
- Dashboard "today"
- Future commitment due/overdue checks
- Forecast `asOfDate`
- Scenario projections
- Imports
- Date filters
- Any server-side date parsing/defaulting using `new Date()`, ISO strings, or
  UTC assumptions

Goal: date-only financial workflows should behave according to Detroit/local
business date, not UTC calendar date.

## User Experience and Workflow

### Account Register Filter Polish

Restyle the Account Register multi-status filter so it feels more native to the
PersFinance UI. The current checkbox behavior works well, but the visual
treatment still feels closer to default browser controls than the rest of the
app.

### Scenario Promotion Bulk Workflow

Current scenario promotion promotes individual scenario items. Replace or
supplement that flow with a bulk selection workflow:

- Add checkboxes for scenario items.
- Add Select All and Clear Selection.
- Add one primary Promote Selected action.
- Include a confirmation dialog summarizing selected items before promotion.

Avoid adding a separate Promote All button unless later testing shows it is
needed. The goal is a safer, clearer flow for promoting several scenario
commitments or transactions without accidental bulk promotion.

### Payee Entry Workflow Refinement

Reduce friction during transaction entry by allowing normal text entry and
autofill for payee names.

On save, check whether the payee or supplier exists. If missing, prompt to add
it or suggest similar existing payees. This should work alongside the existing
Payee merge workflow so accidental duplicates can be cleaned up.

### Future Register View

Add a register-like view of expected future activity for the next 30, 60, or 90
days.

This should remain separate from the factual register. The factual register
should continue to contain only actual transaction rows. Generated future
commitments and scenario items should not pollute the actual register.

### Search / Register Tooling

Improve register search and filtering:

- Better free-text register search
- Saved filters
- Advanced filtering by date, status, payee, category, tag, import batch, and
  reconciliation state

### Statement Enhancements

Improve statement workflow and reporting:

- Better statement workflow/reporting
- Statement history review
- Possible statement reconciliation summaries

## Planning, Forecasting, and Reporting

### Forecast Horizon Expansion

Forecasting supports fixed ranges from 30 days through 10 years. Review
performance and chart readability as real data grows.

Consider:

- Performance
- Generated commitment volume
- Chart readability
- UI usability

Possible presets:

- 90 days
- 1 year
- 2 years
- 5 years
- 10 years

Do not simply increase the limit without validating projection performance and
chart behavior.

### Reports / Dashboard Expansion

Build out additional reporting and dashboard views:

- Spending reports
- Category reports
- Tag reports
- Forecast reports
- Dashboard summary expansion
- Account-level and household-level views, if applicable

### Budgeting

Add a future budgeting module:

- Category/month budgets
- Actual vs budget comparison
- Optional forecast-aware budget view

### Goal Planning

Add goal-planning support:

- Savings goals
- Planned large expenses
- Forecast impact

## Data Model Expansion

### Transaction Tags

Future enhancements for the initial transaction-tag model.

Examples:

- `NYNY-072026`
- `July2026`
- Trip, event, or receipt group labels

Tags should support later filtering, review, and reporting. They are useful for
trip-related spending, receipt grouping, special events, tax-like review groups,
and temporary analysis buckets.

### Multi-Account Future Commitment Allocation

The current Step 2 model uses one optional `future_commitments.account_id`. If
future commitments need allocation across multiple accounts, migrate to a join
table such as `future_commitment_accounts`:

- `commitment_id`
- `account_id`
- allocation metadata

Existing `future_commitments.account_id` values could be copied into the join
table during migration.

### Split Transactions

Support one transaction split across multiple categories.

Preserve reconciliation and import behavior, and consider UI complexity
carefully before adding.

## Operational Hardening

### Register Pagination / Virtualization

Step 1 showed service-level register loading remained responsive with large
datasets, but HTML/browser rendering becomes the practical limit.

Add pagination, windowing, or virtualization before routine imports materially
beyond current tested sizes. Preserve reconciliation and filtering workflows
when adding pagination/windowing.

### Import Preview Session / Concurrent Tabs Review

Import previews are stored in the authenticated PostgreSQL session to preserve
the no-write-before-confirmation rule. Review session storage and expiry
behavior for larger imports and concurrent tabs.

### Dedicated Test Database

Current smoke checks may use the shared configured database and clean up named
fixtures. A dedicated isolated test database would reduce operational risk.

### Dependency Watch: Drizzle Advisory

`npm audit --omit=dev` previously reported the high-severity Drizzle ORM SQL
identifier escaping advisory
[GHSA-gpj5-g38j-94v9](https://github.com/advisories/GHSA-gpj5-g38j-94v9).

No fix was available at the time of the Step 1 doc. PersFinance does not
construct SQL identifiers from import input, but the dependency should remain on
the upgrade/watch list.

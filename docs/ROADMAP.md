# PersFinance Roadmap

This roadmap summarizes the current PersFinance direction and points to parked
items that need later design or hardening. It is intentionally concise; detailed
future-item notes live in [PARKING_LOT.md](PARKING_LOT.md).

## Current Product Shape

PersFinance is an internal personal finance register and planning app centered
on factual account history plus separated future planning.

Current core areas:

- Accounts and account register
- Account-specific CSV import with preview, duplicate review, and rollback
- Statements and reconciliation
- Current Balance calculation
- Linked account transfers
- Future commitments with confirmed register entry
- Baseline account forecasts
- Scenario metadata and scenario commitments
- Scenario overlays on account forecasts
- Scenario commitment promotion into baseline planning
- Payee and category management, including merge workflows

Important boundary: the factual register remains the source of truth for actual
transactions. Future commitments, forecasts, and scenario items support planning
without creating actual register rows until a workflow explicitly enters a real
transaction.

## Completed Foundation

The current docs describe these completed foundations:

- Step 1: CSV import and foundation review
- Step 2: transfer invariants and architecture boundaries
- Step 3: baseline forecasting across commitments, transfers, and future
  transactions
- Step 4: scenario metadata and forecast overlays
- Step 4.5: commitment-backed scenario items and promotion into baseline
  planning

See:

- [Step 1 CSV Import and Foundation Review](STEP_1_IMPORT_AND_FOUNDATION_REVIEW.md)
- [Step 2 Architecture](STEP_2_ARCHITECTURE.md)
- [Step 4 Scenarios](STEP_4_SCENARIOS.md)
- [Step 4.5 Scenario Commitments](STEP_4_5_SCENARIO_COMMITMENTS.md)

## Near-Term Hardening Themes

These are likely candidates before broad feature expansion:

- Local business-date audit for date-only financial workflows, using
  `America/Detroit` as the expected local timezone.
- Register pagination, windowing, or virtualization before materially larger
  routine imports.
- Import duplicate hardening at confirmation time.
- Normalized uniqueness for Payees and Categories.
- Account-scoped locking review for transfers, reconciliation, import rollback,
  and import confirmation.
- Dedicated isolated test database for smoke checks.
- Dependency watch for the Drizzle advisory noted in the parking lot.

## UX Improvement Themes

Likely user-facing polish and workflow work:

- Account Register multi-status filter styling polish.
- Bulk scenario-promotion workflow with selected-item confirmation.
- Lower-friction payee entry with create-or-match prompts.
- Better register search, saved filters, and advanced filters.
- Statement workflow and statement-history improvements.

## Future Product Modules

Potential larger feature areas:

- Transaction tags for trip, event, receipt, tax-like, and temporary review
  groups.
- Future register view for expected 30/60/90 day activity, kept separate from
  the factual register.
- Forecast horizon expansion after performance and chart behavior are validated.
- Split transactions.
- Budgeting with category/month actual-vs-budget views.
- Reports and dashboard expansion.
- Goal planning for savings goals and planned large expenses.
- Multi-account future commitment allocation if commitment planning needs to
  span accounts.

## Planning Principle

Keep actual accounting history, generated planning data, and hypothetical
scenario data visibly separated. New features should preserve reconciliation,
statement history, import rollback rules, and the Current Balance rule before
adding convenience or projection behavior.

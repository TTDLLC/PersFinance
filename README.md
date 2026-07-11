# PersFinance

A focused internal personal finance register and planning app. PersFinance
centers factual account history while keeping future planning and hypothetical
scenario data separate from actual register rows.

Current core scope:

- Accounts
- Account register
- Account-specific CSV transaction import with preview, duplicate review, and rollback
- Statements
- Reconciliation
- Current Balance
- Linked account transfers
- Future commitments with confirmed register entry
- Baseline account forecasts
- Scenario metadata, scenario commitments, and forecast overlays
- Scenario commitment promotion into baseline planning
- Payee and category management, including merge workflows
- Transaction tags for organizing and filtering register activity

Future modules such as budgeting, split transactions, richer reporting, and
future register views are tracked in the roadmap and parking lot.

## Required Software

- Node.js 20+
- PostgreSQL 15+
- npm

## Environment Setup

```bash
cp .env.example .env
```

Update `.env` with your database password, session secret, and initial admin credentials:

```env
DATABASE_URL=postgresql://finance_app:change-this-password@localhost:5432/finance_projection
SESSION_SECRET=use-a-long-random-secret
INITIAL_ADMIN_EMAIL=robert@example.com
INITIAL_ADMIN_PASSWORD=change-me-to-a-real-password
SEED_DEMO_DATA=false
```

Do not commit `.env`.

## Install Dependencies

```bash
npm install
```

## Database

This internal rewrite uses a clean reset/rebuild strategy. Recreate the local database, then run:

```bash
npm run db:migrate
npm run seed
```

For demo accounts as well:

```bash
npm run seed:dev
```

## Development

```bash
npm run dev
```

Open:

```text
http://localhost:3000
```

## Smoke Checks

```bash
npm run test:balance
npm run test:register
npm run test:step2
npm run test:forecast
npm run test:merge
npm run test:import
npm run test:step4-scenarios
npm run test:step4-5-scenario-commitments
npm run test:large-import
```

See [Step 1 CSV Import and Foundation Review](docs/STEP_1_IMPORT_AND_FOUNDATION_REVIEW.md) for the supported CSV format, duplicate and payee behavior, rollback rules, validation plan, and scoped operational findings.

See [Step 2 Architecture](docs/STEP_2_ARCHITECTURE.md) for transfer invariants, commitment separation, and the account-assignment expansion path.

See [Step 4 Scenarios](docs/STEP_4_SCENARIOS.md) and [Step 4.5 Scenario Commitments](docs/STEP_4_5_SCENARIO_COMMITMENTS.md) for the current scenario planning and forecast overlay model.

See [Roadmap](docs/ROADMAP.md) and [Parking Lot](docs/PARKING_LOT.md) for current planning, deferred features, and future hardening items.

## Core Balance Rule

Only the singular `Account` service calculates Current Balance:

```text
Current Balance =
  account.statement_chain_balance
  + sum(active non-void transactions)
```

Active non-void transactions are rows where:

```text
statement_id is null
and status != 'void'
```

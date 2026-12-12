# FreshLedger — Single-Supermarket Inventory Management System

Plain JavaScript full-stack inventory and POS management system for a single supermarket, built with **Node.js + Express**, **Prisma ORM + PostgreSQL**, and **React + Vite** (no TypeScript, no Docker).

## Architecture

- **`backend/`**: Node.js + Express REST API (ESM JavaScript)
  - **ORM & DB**: Prisma 6 + PostgreSQL (10 MVP tables: `users`, `categories`, `products`, `suppliers`, `customers`, `purchases`, `purchase_items`, `sales`, `sale_items`, `stock_adjustments`)
  - **Authentication**: Google OAuth 2.0 / OIDC (Authorization Code + PKCE + `state` + `nonce` via `jose`) with verified email matching against pre-registered accounts in `users`, bound `(oauth_provider, oauth_subject)`, and HTTP-only JWT session cookies
  - **Concurrency & Data Integrity**: Deterministic sorted `SELECT ... FOR UPDATE` row locking inside Prisma `$transaction` blocks, exact BigInt scaled decimal arithmetic (`DECIMAL(12,2)` money, `DECIMAL(12,3)` quantities), PostgreSQL `CHECK (current_stock >= 0)` constraints, and immutable price/cost snapshots on `purchase_items` and `sale_items`
- **`frontend/`**: React 19 + Vite (plain `.jsx`) SPA proxying `/api` to the backend

## Roles & Permissions

Only two roles exist in the database (`MANAGER` and `STAFF`), enforced server-side on every request:

- **`MANAGER`**: Full access — manages staff invitations (`POST /api/users` defaults to `STAFF` and accepts `MANAGER`, `PATCH /api/users/:id/role` changes another account’s role, `POST /api/users/:id/renew-invite`, deactivate/activate), categories, products (including cost prices & archiving), suppliers, customers, purchases (create/edit/receive/cancel), sales (POS + discounts + voiding), all stock adjustments (including `CORRECTION`), and financial reports.
- **`STAFF`**: POS checkout (required customer name and mobile, no discounts), sales history (no voiding), customers, categories/products/suppliers (cost prices hidden), purchases (create/edit/receive), `DAMAGED`/`EXPIRED`/`MISSING` stock adjustments, and non-financial overview/adjustment reports.

## First Manager Setup & Google OAuth Configuration

1. Configure Google Cloud Console OAuth 2.0 Web Client credentials:
   - Authorized redirect URI: `http://localhost:4000/api/auth/google/callback`
2. Ensure PostgreSQL is running locally (`127.0.0.1:5432`) with databases `supermarket_db` and `supermarket_test` owned by role `supermarket`.
3. Configure backend environment and run migrations:
   ```bash
   cd backend
   cp -n .env.example .env
   # Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and a strong JWT_SECRET in .env
   npm install
   npx prisma migrate deploy
   npx prisma generate
   npm run prisma:seed
   ```
4. **Register the first `MANAGER` (required before any login)**:
   ```bash
   cd backend
   npm run bootstrap:manager -- manager@gmail.com "Store Manager"
   ```
   Setup requires an empty users table. Replace the example with the owner’s verified Google email. The owner signs in with that account and can then add staff or managers. Share the login URL directly. The app sends no email. Users cannot change their own role or status.

   If the first setup expires before sign-in (default seven days), a trusted operator with database access can run `npm run bootstrap:manager -- --renew manager@gmail.com` from `backend` using the original email. Renewal requires a single active, expired, unclaimed manager account and preserves its identity.
5. Start the API and React dev servers:
   ```bash
   cd backend && npm run dev
   # in another terminal:
   cd frontend && npm install && npm run dev
   ```
   Open `http://localhost:5173`.

## Verification

The integration suite clears all application tables in the test database. Set TEST_DATABASE_URL in backend/.env to a dedicated migrated database ending in `_test` and run
```bash
cd backend
NODE_ENV=test DATABASE_URL="$(node --env-file=.env -p 'process.env.TEST_DATABASE_URL')" npm test
```

Build the frontend for production:
```bash
cd frontend
npm run build
```

## Checkout and supplier contacts

POST /api/sales requires customerName and customerPhone alongside paymentMethod and items.
Enter a ten-digit Indian mobile starting with 6–9, optionally with +91.
Checkout reuses active customers by canonical phone, keeps their saved names and rejects
inactive accounts. Registration commits with the sale. Historical walk-in sales remain readable.
Directory customers can omit their phone. Supplier phone is optional and supports
7–15 digits with common separators, including landlines.

Run npm run prisma:deploy and npm run prisma:generate from backend before restarting the API.
The checkout_phones migration preserves suppliers.contact_name as an ignored legacy field.
It copies number-like contacts only into blank phones. Blank customer phones become NULL.
Conflicting normalized customer numbers abort the migration. Review those records before
retrying and resolve the failed Prisma migration after confirming rollback. Unrecognized
legacy phones remain stored and require correction on the next customer update.

## Moving weighted average cost

Receipt locks the purchase and product rows. For each product the new cost is
(remaining quantity × current cost + incoming quantity × actual unit cost) / new quantity.
The first receipt after zero stock sets the cost directly. Drafts and cancellations
have no impact. Positive CORRECTION adjustments require an explicit unitCost.
A void restores items at the sale's recorded cost. Sales and losses preserve WAC.

Product WAC and sale snapshots retain 12 fractional digits. Manager reports round
valuation per product and COGS per sale line to cents, half up. Historical sales
keep the original recorded cost, including sales made before WAC adoption.

POST /api/sales also requires a checkoutId UUID. Generate one per checkout and reuse
it with the same payload on retries. The POS retains the ID for unchanged submissions
while mounted. Reusing the ID with different data, another cashier or a voided sale
returns a conflict. Retry purchase receipt with the same purchase ID.

Deploy the backend and frontend together with sales paused during migration.
The moving_average migration renames the existing snapshot column, then reconstructs
current costs in event order for stocked products. Ambiguous times, unknown incoming
costs and unreconciled balances abort the transaction. Review any such records before
retrying. Restart the API with the regenerated Prisma client.

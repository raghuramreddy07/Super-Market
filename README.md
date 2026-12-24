# FreshLedger — Single-Supermarket Inventory Management System

Plain JavaScript full-stack inventory and POS management system for a single supermarket, built with **Node.js + Express**, **Prisma ORM + PostgreSQL**, and **React + Vite** (no TypeScript, no Docker).

## Architecture

- **`backend/`**: Node.js + Express REST API (ESM JavaScript)
  - **ORM & DB**: Prisma 6 + PostgreSQL (10 MVP tables: `users`, `categories`, `products`, `suppliers`, `customers`, `purchases`, `purchase_items`, `sales`, `sale_items`, `stock_adjustments`)
  - **Authentication**: Supabase email OTP and Google OAuth 2.0 / OIDC (Authorization Code + PKCE + `state` + `nonce` via `jose`) with verified Google sign-in and staff self-registration, bound `(oauth_provider, oauth_subject)`, and HTTP-only JWT session cookies
  - **Concurrency & Data Integrity**: Deterministic sorted `SELECT ... FOR UPDATE` row locking inside Prisma `$transaction` blocks, exact BigInt scaled decimal arithmetic (`DECIMAL(12,2)` money, `DECIMAL(12,3)` quantities), PostgreSQL `CHECK (current_stock >= 0)` constraints, and immutable price/cost snapshots on `purchase_items` and `sale_items`
- **`frontend/`**: React 19 + Vite (plain `.jsx`) SPA proxying `/api` to the backend

## Roles & Permissions

Google and email codes both sign in a verified address or create an active
`STAFF` account. Public users can read and modify real store data under the
permissions below. Use a separate database for a public demo. Bootstrap the
owner before opening a fresh installation. Existing users retain their roles.
Email codes never replace a linked Google identity.

Managers invite a specific email through Team. Share the login URL directly.
Changing STAFF to MANAGER issues a pending invitation and pauses access until
the next verified login. Renew expired invitations through Team. Manager
sessions issued before this release require a fresh sign-in. No Neon migration
or seed is required for installations already on the current schema.

### Email verification on Render

1. Use a dedicated Supabase Auth project with email signups and email confirmation
   enabled. Set the Magic Link template to include `{{ .Token }}` instead of a link.
   Configure a six-digit OTP, short expiry and provider rate limits. Configure custom
   SMTP with a verified sender for public delivery. See [email OTP](https://supabase.com/docs/guides/auth/auth-email-passwordless)
   and [SMTP](https://supabase.com/docs/guides/auth/auth-smtp).
2. Set `SUPABASE_URL` (HTTPS project origin) and `SUPABASE_PUBLISHABLE_KEY` on
   Render only. Keep the existing Neon URL, JWT secret and Google credentials.
   No service role key or email callback URL is needed. Missing OTP configuration
   leaves Google available.
3. Deploy backend first, then frontend using the proxy settings below. Test both
   methods with the same address and check /api/auth/me for the same user ID.
   Check a manager invitation and verify STAFF gets HTTP 403 on /api/users and
   POST /api/ai/chat. Never run database tests against production.

Only two roles exist in the database (`MANAGER` and `STAFF`), enforced server-side on every request:

- **`MANAGER`**: Full access — manages staff invitations (`POST /api/users` defaults to `STAFF` and accepts `MANAGER`, `PATCH /api/users/:id/role` changes another account’s role, `POST /api/users/:id/renew-invite`, deactivate/activate), categories, products (including cost prices & archiving), suppliers, customers, purchases (create/edit/receive/cancel), sales (POS + discounts + voiding), all stock adjustments (including `CORRECTION`), and financial reports.
- **`STAFF`**: POS checkout (required customer name and mobile, no discounts), sales history (no voiding), customers, categories/products/suppliers (cost prices hidden), purchases (create/edit/receive), `DAMAGED`/`EXPIRED`/`MISSING` stock adjustments, and non-financial overview/adjustment reports.

## Frontend with the deployed Render API

Run `npm ci` and `npm run dev` in `frontend` and open `http://localhost:5173`.
The default upstream is https://super-market-841u.onrender.com. Local checkout and inventory
actions affect production. Copy `frontend/.env.example` to `frontend/.env.local` to override
the Vite proxy target with API_ORIGIN. Keep VITE_API_BASE=/api so requests and OAuth
cookies use the frontend host. Never put backend credentials in frontend variables.

For Vercel choose the frontend root, Vite, npm run build and dist. The external /api rewrite
in frontend/vercel.json sets the production upstream. Update it if Render changes hosts.
Use NODE_ENV=production on Render and keep the database and authentication secrets there.
Set CORS_ORIGIN to comma-separated trusted origins without trailing slashes. Set FRONTEND_URL
to the active frontend origin and GOOGLE_REDIRECT_URI to that origin plus
`/api/auth/google/callback`. Register this exact callback in Google Cloud. For local testing
use http://localhost:5173, then switch both redirect settings to the final HTTPS Vercel origin.
The backend supports one active OAuth redirect pair at a time.

## Separate local backend setup (optional)

For an isolated local backend only, override API_ORIGIN=http://127.0.0.1:4000 in
frontend/.env.local before starting Vite. Keep production databases out of local tests.


1. Configure Google Cloud Console OAuth 2.0 Web Client credentials:
   - Authorized redirect URI: `http://localhost:5173/api/auth/google/callback`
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
4. **Register the first `MANAGER` before opening registration on a new installation**:
   ```bash
   cd backend
   npm run bootstrap:manager -- manager@gmail.com "Store Manager"
   ```
   Setup requires an empty users table. Replace the example with the owner’s verified Google email. The owner signs in with that account and can then add staff or managers. Share the login URL directly. Invitations do not automatically send email. Users cannot change their own role or status.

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

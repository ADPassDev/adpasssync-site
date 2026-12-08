# Dodo Payments setup

The portal sells ADPassSync Professional through Dodo Payments, which is the
merchant of record. Set everything up in Dodo's **test mode** first, test it,
then repeat the same steps in live mode.

## How payments become licenses

- Up to 50 active AD users are free and built into the product.
- Past that, customers pay $5 per active AD user per year for **all** their
  users, billed yearly and renewed automatically. The subscription's quantity
  is the license's user count. The portal only creates checkouts for 51 and
  up, server-side, so the quantity can't be changed in the browser.
- Dodo's webhook is the only thing that grants anything. A customer is
  licensed until the end of the latest billing period a payment covered:
  - `subscription.active` (and every other `subscription.*` event) makes the
    site re-read the subscription from Dodo. While it's active, the customer
    has paid up to its next billing date.
  - `payment.succeeded` extends the term to the end of the period the payment
    covered (its `service_periods`).
- **Cancelling** stops renewal; the paid term runs to its end.
- A **full refund** of the purchase or a renewal, or a **lost or accepted
  dispute**, ends the paid term at once and cancels the subscription in Dodo.
  Partial refunds, and refunds Dodo makes when the customer lowers their user
  count, leave the term alone.
- Every change reissues the license for the customer's registered
  installation, keeps their full bloom filter key in step (it's revoked when
  they're back on the free tier), and emails them when they gain or keep a
  paid term.

Webhooks are verified with the Standard Webhooks scheme (`webhook-id`,
`webhook-timestamp`, `webhook-signature`; HMAC-SHA256 over the raw body,
timestamps within 5 minutes), and each `webhook-id` is processed once.
Subscription events don't carry an updated-at time to order them by, so the
handler reads the subscription's current state from Dodo instead of trusting
the payload; a failed lookup returns 500 and Dodo retries.

## 1. Product

Products > Create product: "ADPassSync Professional".

- Type: subscription, $5.00 USD, billed every 1 year. The price is per unit:
  the portal sends the number of users as the quantity.
- No trial: the site treats an active subscription as paid up to its next
  billing date.
- Tax category: whichever Dodo says fits subscription software.

Put the product ID (`pdt_...`) in `DODO_PRODUCT_ID` in `wrangler.jsonc`.
Subscriptions for any other product are ignored by the webhook.

## 2. API key

Developer > API keys: create one. Test-mode keys start `dodo_test_` and only
work in test mode; live keys start `dodo_live_`. Store it as a secret:

```bash
npx wrangler secret put DODO_API_KEY
```

## 3. Webhook

Developer > Webhooks > Add endpoint:

- URL: `https://adpasssync.com/api/dodo/webhook`
- Events: `payment.succeeded`, `refund.succeeded`, `dispute.lost`,
  `dispute.accepted`, and all `subscription.*` events (`subscription.active`,
  `subscription.renewed`, `subscription.updated`, `subscription.plan_changed`,
  `subscription.on_hold`, `subscription.past_due`, `subscription.paused`,
  `subscription.unpaused`, `subscription.cancelled`, `subscription.failed`,
  `subscription.expired`).

Copy the endpoint's signing secret (`whsec_...`) and store it:

```bash
npx wrangler secret put DODO_WEBHOOK_SECRET
```

## 4. Environment

`DODO_ENV` in `wrangler.jsonc` is `"test"` while testing and `"live"` for
live. The API key, webhook secret and product ID must all come from that same
mode. Until all three are set, the dashboard offers quote requests instead of
checkout. That includes the webhook secret: without it every payment
notification is rejected, so a checkout would take money that never becomes a
license.

While `DODO_ENV` is `"test"`, only the accounts listed in `DODO_TESTERS` can
buy. Test-mode checkouts take Dodo's published test cards, so this stops
anyone else getting a paid license for nothing while the live site is pointed
at test mode. Everyone else sees quote requests, and test-mode payments for
their accounts grant nothing. Store the list as a secret, so the addresses
stay out of this public repository:

```bash
npx wrangler secret put DODO_TESTERS
```

Enter one or more portal sign-in emails, separated by commas.

## 5. Deploy

```bash
npm run deploy
```

This applies any pending migrations to the production database first (0003
adds the `dodo_*` tables), then deploys the Worker. If a migration fails, the
deploy doesn't run. Merging to `main` does the same through Cloudflare's
Workers Builds; see the note on `DB` in `wrangler.jsonc` for the two build
settings that depends on.

Set the secrets before filling in the product ID: until it's set, purchasing
stays off, so the order doesn't matter to customers.

## 6. Test in test mode

1. Sign in to the portal with an account listed in `DODO_TESTERS` and
   register an Install ID (any UUID works for this test).
2. Buy 51 or more users with one of Dodo's test cards. Checkout opens on
   Dodo's hosted page and returns to the dashboard.
3. Within a few seconds the Plan card shows Professional, the License card
   offers a `license.json` for that many users, and the full breached-password
   database key appears.
4. Change the user count, then cancel in Manage billing: the plan keeps its
   paid term. Then fully refund the purchase in the Dodo dashboard: the plan
   goes back to Free and the key stops working.
5. Sign in with an account that isn't a tester: the Plan card offers a quote
   request, not a checkout.
6. In Developer > Webhooks, check the endpoint's delivery log: every event
   should have a 2xx response.

Things to confirm in test mode, because Dodo's documentation doesn't settle
them:

- that cancelling with `PATCH /subscriptions/{id}` `{ "status": "cancelled" }`
  (sent after a full refund or lost dispute) cancels immediately;
- that renewal payments carry `service_periods`. If they don't, the term still
  extends through `subscription.renewed`, which re-reads the next billing date.

## 7. Go live

Before switching:

- **Product release.** Paid licenses are uploaded on the product's License
  page. Releases up to 0.9.4.0 only accept them after an admin saves
  `https://adpasssync.com/api/public-key` to a file and points
  `license_public_key_path` at it. The next release has the key built in and
  links its License page to the portal.
- **Dodo's business verification** of AD Argus Cybersecurity Corporation and
  `adpasssync.com`. Dodo reviews the site for pricing, terms, a privacy policy
  and a refund policy. They're at `/legal/terms.html`,
  `/legal/refund-policy.html`, `/legal/privacy.html` and `/legal/eula.html`,
  linked from every page's footer, and name Dodo Payments as reseller and
  merchant of record. Dodo publishes no buyer terms or registered entity
  name to cite, so the pages don't link to any; add them if Dodo gives you
  wording during verification.

Then:

1. Finish the test-mode refund (step 6.4), so test accounts are back on Free
   and their keys are revoked.
2. Clear the test-mode records. They name test customers and subscriptions
   that don't exist in live mode, and would break checkout for the test
   accounts:

   ```bash
   npx wrangler d1 execute adpasssync-db --remote --command "DELETE FROM dodo_webhook_events; DELETE FROM dodo_payments; DELETE FROM dodo_subscriptions; DELETE FROM dodo_customers;"
   ```

3. Repeat steps 1 to 3 in live mode: product, API key, webhook endpoint.
4. Store the live API key and the live endpoint's signing secret:

   ```bash
   npx wrangler secret put DODO_API_KEY
   ```

   ```bash
   npx wrangler secret put DODO_WEBHOOK_SECRET
   ```

5. In `wrangler.jsonc`, set `DODO_ENV` to `"live"` and `DODO_PRODUCT_ID` to
   the live product, then deploy straight away (steps 4 and 5 back to back:
   in between, the site holds live keys with test settings and checkouts
   fail):

   ```bash
   npm run deploy
   ```

6. Disable the test-mode webhook endpoint, and remove the tester list, which
   live mode ignores:

   ```bash
   npx wrangler secret delete DODO_TESTERS
   ```

# FastSpring setup

The portal sells ADPassSync Professional through FastSpring, which is the
reseller and merchant of record. Set everything up against FastSpring's
**test storefront** first, test it, then switch to the live storefront.

FastSpring has one set of API credentials and one catalog for both. What
makes an order a test order is the storefront it's placed on: the test
storefront (`<store>.test.onfastspring.com`) takes FastSpring's test cards,
and its orders, subscriptions and events carry `"live": false`.

## How payments become licenses

- Up to 50 active AD users are free and built into the product.
- Past that, customers pay $5 per active AD user per year for **all** their
  users, billed yearly and renewed automatically. The subscription's quantity
  is the license's user count. The portal only creates checkout sessions for
  51 and up, server-side (`POST /sessions`), so the product, quantity and
  account can't be changed in the browser. The order is tagged with the
  portal account's ID.
- FastSpring's webhook is the only thing that grants anything. A customer is
  licensed until the end of the latest billing period a payment covered:
  - every `subscription.*` event, and `order.completed` for the initial
    purchase, make the site re-read the subscription from FastSpring
    (`GET /subscriptions/{id}`). While it's `active`, the customer has paid up
    to its next charge date; while it's `canceled` (still active, won't
    renew), up to its deactivation date. `overdue` extends nothing.
  - `subscription.charge.completed` is recorded as a renewal (the first
    charge of a billing period) or a proration (users added mid-year), so a
    later refund knows which one it refunds.
- **Cancelling** stops renewal; the paid term runs to its end.
- A **full refund** of the purchase or a renewal, or a **chargeback**
  (`return.created` with type `CHARGEBACK`), ends the paid term at once and
  cancels the subscription in FastSpring (`DELETE /subscriptions/{id}?billingPeriod=0`).
  Partial refunds, refunds of a proration charge, and refunds FastSpring
  makes when the customer lowers their user count leave the term alone.
- Every change reissues the license for the customer's registered
  installation, keeps their full bloom filter key in step (it's revoked when
  they're back on the free tier), and emails them when they gain or keep a
  paid term.
- **Test orders** (`"live": false`) only count while `FASTSPRING_ENV` is
  `"test"`, and only for the accounts in `FASTSPRING_TESTERS`. In live mode
  they grant nothing, so a test card can never buy a real license.

Webhooks are verified with FastSpring's `X-FS-Signature` header: base64
HMAC-SHA256 of the raw body, keyed with the webhook's secret. FastSpring
signs no timestamp, so each event ID is processed once, and handlers re-read
state from the API instead of trusting the payload: a replayed delivery can
only re-apply the current state. The endpoint replies `202` with the IDs it
processed, one per line, so FastSpring retries only the events that failed
(for up to 7 days).

## 1. Product

Catalog > Subscriptions > Create subscription: "ADPassSync Professional".

- Product path (ID): e.g. `adpasssync-professional`. It goes in
  `FASTSPRING_PRODUCT`; subscriptions for any other product are ignored.
- Price: $5.00 USD per unit, billed every 1 year. The portal sends the
  number of users as the quantity.
- Quantity behaviour: **lock** it, so the buyer can't change the user count
  in checkout (the portal sets it, and the dashboard changes it later).
- No free trial: the site treats an active subscription as paid up to its
  next charge date.
- Tax category: whichever FastSpring says fits downloadable business
  software.

## 2. Storefront

Storefronts > Web storefronts: create one (e.g. `adpasssync`). The portal
sends buyers to `https://<storefront>/session/<session id>` by top-level
navigation, so the site needs no FastSpring script and its
Content-Security-Policy stays as it is.

Put the storefront's host and path, without `https://`, in
`FASTSPRING_STOREFRONT` in `wrangler.jsonc`, the **test** one while testing,
here `adpasssync.test.onfastspring.com`.

If the storefront lets you set where buyers go after a completed order, use
`https://adpasssync.com/portal/dashboard?checkout=done`. It's optional: the
dashboard also notices a checkout started in the same tab in the last hour,
and waits for the payment to show.

## 3. API credentials

Developer Tools > APIs > API Credentials > Create. The password is shown
once. Store both as secrets:

```bash
npx wrangler secret put FASTSPRING_API_USERNAME
```

```bash
npx wrangler secret put FASTSPRING_API_PASSWORD
```

## 4. Webhook

Developer Tools > Webhooks > Configuration > Add webhook:

- Get webhooks from: **test** while testing (switch to **live** at go-live).
- Add URL endpoint:
  `https://adpasssync-site.pidclawbot.workers.dev/api/fastspring/webhook`,
  with an **HMAC SHA256 Secret** (a long random string; generate one with
  `openssl rand -base64 32`). See below for why it isn't on adpasssync.com.
- Events: `order.completed`, `return.created`, `chargeback.created`, and the
  subscription events `subscription.activated`, `subscription.updated`,
  `subscription.canceled`, `subscription.uncanceled`,
  `subscription.deactivated`, `subscription.paused`, `subscription.resumed`,
  `subscription.charge.completed`, `subscription.charge.failed` and
  `subscription.payment.overdue`.
- Webhook expansion and personal data aren't needed (both are handled if on).

Store the same secret:

```bash
npx wrangler secret put FASTSPRING_WEBHOOK_SECRET
```

### Why the webhook uses the workers.dev address

Cloudflare's Bot Fight Mode on the adpasssync.com zone blocks FastSpring's
webhook deliveries with a 403 before they reach the Worker: they come from
FastSpring's servers on AWS, which Bot Fight Mode treats as bots. On the Free
plan Bot Fight Mode can't make exceptions, so the webhook points at the
Worker's own `workers.dev` address instead, which the zone's security settings
don't cover. The same code answers there, and every delivery still has to
carry a valid `X-FS-Signature`, so this is no less safe.

- Keep the workers.dev route on. `wrangler.jsonc` sets `"workers_dev": true`
  so deploys don't turn it off; don't disable it in the Cloudflare dashboard
  (Worker > Settings > Domains & Routes) either, or webhooks stop arriving.
- To move the webhook back to `https://adpasssync.com/api/fastspring/webhook`,
  either turn Bot Fight Mode off, or, on a paid plan (Super Bot Fight Mode),
  add a WAF custom rule that skips bot protection for
  `http.request.uri.path eq "/api/fastspring/webhook"`. Then change the URL in
  FastSpring and check the next delivery gets a 202.
- A delivery that gets a 403 with no JSON body was blocked by Cloudflare, not
  by the site: the site answers 401, 400, 500 or 202. Check Security > Events
  on the zone to see which service blocked it.

## 5. Environment

`FASTSPRING_ENV` in `wrangler.jsonc` is `"test"` while testing and `"live"`
for live. Until the product, storefront and all three secrets are set, the
dashboard offers quote requests instead of checkout. That includes the
webhook secret: without it every payment notification is rejected, so a
checkout would take money that never becomes a license.

While `FASTSPRING_ENV` is `"test"`, only the accounts listed in
`FASTSPRING_TESTERS` can buy. Store the list as a secret, so the addresses
stay out of this public repository:

```bash
npx wrangler secret put FASTSPRING_TESTERS
```

Enter one or more portal sign-in emails, separated by commas.

## 6. Deploy

```bash
npm run deploy
```

This applies any pending migrations to the production database first (0004
adds the `fastspring_*` tables; the old `dodo_*` and `paddle_*` tables stay,
unused), then deploys the Worker. Merging to `main` does the same through
Cloudflare's Workers Builds; see the note on `DB` in `wrangler.jsonc`.

Set the secrets before filling in the product and storefront: until they're
set, purchasing stays off, so the order doesn't matter to customers.

## 7. Test on the test storefront

1. Sign in to the portal with an account listed in `FASTSPRING_TESTERS` and
   register an Install ID (any UUID works for this test).
2. Buy 51 or more users with one of FastSpring's test cards. Checkout opens
   on the test storefront.
3. Back on the dashboard, within a few seconds the Plan card shows
   Professional, the License card offers a `license.json` for that many
   users, and the full breached-password database key appears.
4. Change the user count (the preview shows the prorated charge), then
   cancel under Manage billing: the plan keeps its paid term. Then fully
   refund the original order in the FastSpring app: the plan goes back to
   Free and the key stops working.
5. Sign in with an account that isn't a tester: the Plan card offers a quote
   request, not a checkout.
6. In Developer Tools > Webhooks, check the delivery log: every event should
   be processed (`GET /events/unprocessed` should come back empty).

Things to confirm in test mode, because FastSpring's documentation doesn't
settle them:

- that `https://<storefront>/session/<id>` opens the web storefront's
  checkout for a session made with `POST /sessions`;
- that `GET /subscriptions/{id}` returns `next` (or `nextInSeconds`) and,
  once canceled, `deactivationDate`; the code also reads `nextChargeDate`;
- that a quantity change with `prorate: true` charges the difference at once
  (confirmed in test). The dashboard prices it first with
  `POST /subscriptions/estimate`, reading `amountDue.totalAmountDue`. When
  FastSpring won't prorate the subscription, `isProratable` is false and the
  dashboard shows its `prorationStatus` (for example, no default payment
  method) instead of a price. If the estimate has no amount, the dashboard
  says "the difference is settled now" instead of a figure;
- that `subscription.charge.completed` carries `order` and `sequence`, and
  that a renewal's `sequence` is one more than the period before. A renewal
  is the first charge recorded for its `sequence`; if that's wrong, a full
  refund of a renewal won't end the term (it errs on the customer's side);
- that a refunded order unknown to the site (bought before the webhook was
  set up) is found by `GET /orders/{id}` with `items[].subscription`.

## 8. Go live

Before switching:

- **Product release.** Paid licenses are uploaded on the product's License
  page. Releases up to 0.9.4.0 only accept them after an admin saves
  `https://adpasssync.com/api/public-key` to a file and points
  `license_public_key_path` at it. The next release has the key built in and
  links its License page to the portal.
- **FastSpring's account approval** of AD Argus Cybersecurity Corporation and
  `adpasssync.com`. FastSpring reviews the site for pricing, terms, a privacy
  policy and a refund policy. They're at `/legal/terms.html`,
  `/legal/refund-policy.html`, `/legal/privacy.html` and `/legal/eula.html`,
  linked from every page's footer, and name FastSpring as reseller and
  merchant of record. If FastSpring asks for specific wording (for example
  linking its own buyer terms), add it then.

Then:

1. Finish the test refund (step 7.4), so test accounts are back on Free and
   their keys are revoked.
2. Clear the test records. They name test accounts and subscriptions:

   ```bash
   npx wrangler d1 execute adpasssync-db --remote --command "DELETE FROM fastspring_events; DELETE FROM fastspring_orders; DELETE FROM fastspring_subscriptions; DELETE FROM fastspring_accounts;"
   ```

3. In the webhook's settings, switch "Get webhooks from" to **live**. Keep
   the URL endpoint on the workers.dev address (see section 4).
4. In `wrangler.jsonc`, set `FASTSPRING_ENV` to `"live"` and
   `FASTSPRING_STOREFRONT` to the live storefront
   (`adpasssync.onfastspring.com`, the same host without `.test`), then deploy:

   ```bash
   npm run deploy
   ```

5. Remove the tester list, which live mode ignores:

   ```bash
   npx wrangler secret delete FASTSPRING_TESTERS
   ```

6. Delete the Dodo secrets, which nothing reads any more:

   ```bash
   npx wrangler secret delete DODO_API_KEY
   ```

   ```bash
   npx wrangler secret delete DODO_WEBHOOK_SECRET
   ```

   Delete any `PADDLE_*` secrets left from before Dodo the same way;
   `npx wrangler secret list` shows what's there (names only).

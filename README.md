# jordan-drop

A night-out kit shop with an AI helper, built on Cloudflare Workers.

## What is here

- The shop: browse, bag, pay with Stripe, track an order, leave a review.
- The owner's page at `/admin`: products, research, orders, messages, friends, reviews, money, settings and a Set up page.
- One Worker, a D1 database (`jordan-drop`), an R2 bucket (`jordan-drop-media`) and Workers AI.
- A job every 15 minutes (`*/15 * * * *` in `wrangler.jsonc`): refunds that are due, and new Shopify orders.

## Run the tests

```
npm test
```

## Put it online

1. Set the secrets with `npx wrangler secret put <NAME>`:

   | Name | What it is for |
   | --- | --- |
   | `ENCRYPTION_KEY` | Locks the keys the owner pastes in. A long random string. Do not change it later, except at [handover](docs/handover.md). |
   | `STRIPE_SECRET_KEY` | A Stripe test key to begin with. The owner's own key replaces it. |
   | `STRIPE_WEBHOOK_SECRET` | Optional. The Set up page makes this for the owner's key. |
   | `HEALTH_KEY` | Sent as `x-health-key` to `/api/health/checkout` for the full checkout check. |

2. Run `npm run deploy`. It runs the database migrations, then deploys.

## Try a change before it goes live

Run `npm run preview` (needs Wrangler 4.135.0 or later). It makes a Cloudflare Preview that has its own database (`jordan-drop-preview`) and its own picture bucket (`jordan-drop-media-preview`), so nothing you do there reaches the live shop. It has none of the live secrets, and the 15-minute job does not run there.

Do not use `wrangler versions upload` to try a change: a version runs against the live database. Version links are switched off (`preview_urls` in `wrangler.jsonc`).

## Hidden from search

Every page is sent with `noindex` until the variable `SHOW_IN_SEARCH` is `yes`.
Leave it unset until the owner says the shop can be found on Google and Bing.

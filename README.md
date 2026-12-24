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
   | `ENCRYPTION_KEY` | Locks the keys the owner pastes in. A long random string. Do not change it later. |
   | `FIRST_PASSCODE` | The start code the owner types once to make her login. |
   | `STRIPE_SECRET_KEY` | A Stripe test key to begin with. The owner's own key replaces it. |
   | `STRIPE_WEBHOOK_SECRET` | Optional. The Set up page makes this for the owner's key. |
   | `HEALTH_KEY` | Sent as `x-health-key` to `/api/health/checkout` for the full checkout check. |

2. Run `npm run deploy`. It runs the database migrations, then deploys.

## Hidden from search

Every page is sent with `noindex` until the variable `SHOW_IN_SEARCH` is `yes`.
Leave it unset until the owner says the shop can be found on Google and Bing.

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

Run `npm run preview`. It puts your change on a second Worker, `jordan-drop-preview`, and prints its address, https://jordan-drop-preview.seq-taylor.workers.dev. That copy has its own database (`jordan-drop-preview`) and its own picture bucket (`jordan-drop-media-preview`), so nothing you do there reaches the live shop. It has none of the live secrets, the 15-minute job does not run there, and search engines are told to leave it out. Anyone with the address can open it, and the next `npm run preview` replaces what is on it.

Nothing makes a sign-in link for the preview, so try a back-room change on the copy on your computer instead. Run `npx wrangler d1 migrations apply jordan-drop --local`, then `node scripts/handover.mjs --link --url https://local`, start `npm run dev`, and open the printed link with `https://local` changed to the address `npm run dev` shows (usually `http://localhost:8787`).

Do not use `wrangler versions upload` to try a change: a version runs against the live database. Version links are switched off (`preview_urls` in `wrangler.jsonc`).

The top of `wrangler.jsonc` also names the preview copies (`preview_database_id`, `preview_bucket_name`), so `wrangler dev --remote` uses them too. Two things follow:

- The deploy log prints the preview database's id next to `DB`. The live Worker is still bound to `database_id`.
- `npm run dev` keeps its local data under the preview id. If a local copy you used before looks empty, run `npx wrangler d1 migrations apply jordan-drop --local`.

## Hidden from search

Every page is sent with `noindex` until the variable `SHOW_IN_SEARCH` is `yes`.
Leave it unset until the owner says the shop can be found on Google and Bing.

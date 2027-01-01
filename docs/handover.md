# Handing the shop to its owner

The shop was tried with the builder's own practice keys. These steps take them out before the owner gets in.
Run the commands from this folder, signed in to the Cloudflare account that runs the shop (`npx wrangler login`).

## 1. Remove the connections in the admin

Sign in, open `/admin/connections` and press **Remove** on every service that was tried.
Do this first: Remove for Stripe and Whop also deletes the order link the shop made in that account,
and the shop cannot do that once the key is gone.

In Stripe, Whop, Shopify, Postiz, CJ, Resend, Meta and TikTok, delete any practice key or app made for the trial.

## 2. Look, then remove

```
node scripts/handover.mjs --remote
node scripts/handover.mjs --remote --wipe --also friends,drop-list,expenses,details --my-sign-in <the email you signed in with>
```

The first line changes nothing. It lists what is there.
Leave a name out of `--also` to keep it. `details` is the shop email, mailing address, state and photo.

Always removed: practice orders, reviews and emails, every saved key, every sign-in, the passcode and login email,
setup and reset links, ads, and the Shopify and Whop links on products. The Stripe secrets on the Worker are deleted
and a new `ENCRYPTION_KEY` is set. Products stay.

The wipe stops if there is a real order. On the live shop (`--remote`) it also stops if the script has already made a
handover link there, if a setup link is still pending, or if a sign-in email is saved that is not the one given to
`--my-sign-in`. Use that option only for your own sign-in from trying the shop, never for the owner's, and only while no
setup link has gone to the owner. A stop for a link already made is on purpose: from then on the live shop is treated as
the owner's, and the script will not wipe it.
If it says `NOT FINISHED`, resolve the reported issue before retrying. Issue the setup link after cleanup.

Tried a link on the copy on your computer (`--link` without `--remote`)? That never locks anything. Clear the copy with
`node scripts/handover.mjs --wipe` and try again.

## 3. Send the setup link

```
node scripts/handover.mjs --remote --link --url https://<the shop address>
```

This prints a setup link that never runs out: it opens as often as she taps it and stops once her passcode is made. Put it in place of `{{SETUP_LINK}}` in
[welcome-email.md](welcome-email.md) and send that to the owner only.
Run the same line again for a new link. If the owner already has a passcode, it prints a reset link that lasts 1 hour.

## If the owner connects Whop

The Whop card asks for an "Admin" key. To give the key less, these are the permissions Whop's API
(`https://api.whop.com/api/v1/openapi.json`) names for the calls the shop makes:
`access_pass:create`, `access_pass:update`, `plan:create`, `plan:update`, `developer:manage_webhook`,
`payment:basic:read`, `member:basic:read`, `shipment:create`. This narrower key has not been tried on a real account.

## What does not change

The shop still runs in the builder's Cloudflare account. Moving it to the owner's own account is a separate job.

Without `--remote`, the script works on the local copy of the database on your computer.

## Open: prove Shopify on the owner's store

Open since 26 Dec 2026. The Shopify tests use recorded replies, so no real Shopify store has been tried. A sentence on the privacy page shows only that the code is deployed, not that Shopify works.

Once the owner has connected Shopify, check all three, and write the date next to each:

| Step | What proves it | Proven on |
| --- | --- | --- |
| Open a live box (not an example) under Products and press **Put it on Shopify** | The box appears on the Shopify store | |
| Place a paid order for that box on Shopify, then open Orders and press **Get Shopify orders now** | The order is listed with **From Shopify**, and the Shopify card says "Shopify checked" with today's date and no error | |
| Open that order, add a tracking number and mark it shipped | The shop says "Shopify marked it shipped and emails the buyer." and Shopify shows the order as fulfilled with that number | |

Use an order of your own, with your own email address: Shopify emails the buyer when it is marked shipped.

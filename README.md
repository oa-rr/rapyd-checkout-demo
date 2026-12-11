# rapyd-checkout-demo

**Live site: https://oa-rr.github.io/rapyd-checkout-demo/**

Rapyd **sandbox** checkout demo ("LATAM SE Store") for the LATAM sales engineering team, published on GitHub Pages. Countries: AR, BR, CL, CO, CR, GT, HN, MX, PA, PE, SV. The UI is in Spanish, English, Portuguese and Hebrew.

- `index.html`: the store at the payment step: hosted payment link, reusable Payment Link, Toolkit with every method, Toolkit digital wallets, Toolkit one button per method, direct card by API (capture on/off, 3DS on/off), Save Card Details Page, subscriptions by the Hosted Subscription Page (Rapyd Billing; completes in the sandbox only in MX) and Group Payments (one order, two cards), plus capture (full or partial) / void / refund / complete payment. A technical view on the right shows the signed request, Rapyd's response, the Toolkit code, live events and the webhooks Rapyd sent for the current payment. Reads `config.json`.
- `worker/`: Cloudflare Worker (sandbox) that signs every live call: payment methods and required fields per country, checkouts, direct payments, capture, void, refund, complete payment, group payments and subscriptions. It also receives Rapyd webhooks at `/webhooks/rapyd` (signature checked, kept one day in a SQLite Durable Object, Workers Free) once that URL is registered in Client Portal → Developers → Webhooks. Deployed by hand with `npx wrangler deploy`.
- `scripts/generate-config.mjs`: creates the Colombia checkouts with `POST /v1/checkout` and stores, per country, the card brands active today and their required fields; writes `config.json`.
- `.github/workflows/pages.yml`: runs daily, by hand and on every push; publishes to Pages. If Rapyd fails it keeps the last `config.json` and the job ends red.
- `logos/`: one 80×40 logo set for card brands and payment methods.

Configuration: the sandbox keys as GitHub repository secrets and Worker secrets (`RAPYD_ACCESS_KEY`, `RAPYD_SECRET_KEY`). There are no keys in the repo or in the page.

Architecture diagrams: [docs/architecture.md](docs/architecture.md).

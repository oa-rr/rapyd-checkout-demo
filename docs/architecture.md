# Architecture

Drawn from the current code (`index.html`, `worker/index.mjs`, `scripts/*.mjs`, `.github/workflows/pages.yml`, `worker/wrangler.toml`). Everything runs against the Rapyd **sandbox**.

## System overview

![System overview](architecture/overview.png)

Who talks to whom, where the keys live (Worker secrets and GitHub repository secrets only; never in the page or the repo), and how the page and the Worker are deployed.

## Payment flows

![Payment flows](architecture/flows.png)

Direct card by API, Toolkit or hosted page, completing a pending APM, and capture / void / refund, each with its failure exits.

## Known gaps

- The Worker is not deployed by CI: a change under `worker/` is live only after `npx wrangler deploy`.
- The `idempotency` header is new on every call, so a double click creates two payments.
- CORS only stops other websites; anyone with `curl` can create sandbox payments or void/refund any payment id. There is no rate limit.
- Payment methods per country and `required_fields` are cached in the Worker's memory until Cloudflare recycles the isolate.
- Refunds are always for the full amount.
- No database and no webhooks: status is read when an operation runs.

## Keeping this up to date

The diagrams are plain Python (no dependencies) in `docs/architecture/`:

```sh
python3 docs/architecture/build.py   # writes overview.svg and flows.svg, warns if text overflows a box
docs/architecture/render.sh          # renders the PNGs with headless Chromium
```

Update `overview.py` when a Worker route, a secret or the workflow changes, and `flows.py` when a payment flow changes.

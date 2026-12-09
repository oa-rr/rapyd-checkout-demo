from _lib import *

ITEMS = [("Reachable from the internet", PUBLIC, False), ("Our code", INTERNAL, False),
         ("Third-party service / visitor", EXTERNAL, False), ("Stored data / secrets", STORAGE, False),
         ("Money (Rapyd sandbox)", MONEY, False), ("Build and release", CI, False)]


def build(path):
    s = Svg("overview", 1800, 1500, "LATAM SE Store: system overview",
            "A static page on GitHub Pages calls a Cloudflare Worker that signs every Rapyd sandbox request; GitHub Actions rebuilds the page and its config.json every day.")
    # ---- browser
    s.zone(30, 110, 330, 420, "BROWSER", "any device")
    s.box(50, 170, 290, 80, "Visitor", ["sales engineer or client", "in a live demo"], EXTERNAL)
    s.box(50, 290, 290, 170, "Store page: index.html", ["country, language, option", "card form from required_fields", "Toolkit mount, operations panel", "technical view: signed request,", "Rapyd response, live events"], INTERNAL, size=11)
    s.arrow([(195, 250), (195, 290)]); s.badge(222, 270, 1)
    # ---- cloudflare
    s.zone(430, 110, 420, 420, "CLOUDFLARE", "workers.dev, free plan")
    s.box(450, 170, 380, 230, "Worker: rapyd-checkout-demo-api", ["GET /methods · GET /required", "POST /checkout", "POST /payments", "POST /payments/:id/capture | cancel |", "refund | complete", "GET /payments/:id", "CORS: oa-rr.github.io only", "amounts fixed per country (server)", "traces mask the key and the card"], PUBLIC, size=11)
    s.box(450, 420, 380, 90, "Worker secrets", ["RAPYD_ACCESS_KEY, RAPYD_SECRET_KEY", "set with wrangler secret put"], STORAGE, size=11)
    s.arrow([(340, 300), (450, 300)]); s.badge(395, 300, 2)
    s.arrow([(640, 420), (640, 400)])
    # ---- rapyd
    s.zone(920, 110, 850, 420, "RAPYD SANDBOX", "never production")
    s.box(940, 170, 400, 120, "REST API", ["sandboxapi.rapyd.net", "HMAC-SHA256 signed requests", "payments, checkouts, refunds,", "customers, completePayment"], MONEY, size=11)
    s.box(940, 340, 400, 160, "Hosted checkout + Toolkit", ["Rapyd's page and its iframe,", "loaded by the store page;", "3DS and APM redirects come", "back with ?estado=", "(Toolkit runs in the browser)"], EXTERNAL, size=11)
    s.box(1380, 170, 370, 150, "Data kept by Rapyd", ["no database in this repo:", "checkouts, payments, refunds,", "customers, methods per country,", "required_fields per type"], STORAGE, size=11)
    s.box(1380, 360, 370, 140, "Client Portal", ["Payment Links, made by hand", "(Colombia today)", "Apple Pay domain check", "(not done)"], EXTERNAL, size=11, tag="BY HAND")
    s.arrow([(830, 230), (940, 230)]); s.badge(885, 230, 3)
    s.arrow([(1340, 230), (1380, 230)], both=True)
    s.arrow([(250, 460), (250, 550), (1140, 550), (1140, 500)], color=EXTERNAL[1], both=True); s.badge(700, 550, 4, EXTERNAL[1])
    # ---- github
    s.zone(30, 590, 1740, 190, "GITHUB")
    s.box(50, 650, 330, 110, "Pages", ["oa-rr.github.io/", "rapyd-checkout-demo", "index.html, logos/, config.json"], PUBLIC, size=11)
    s.box(430, 650, 400, 110, "Actions: pages.yml", ["push to main, daily 05:17 Bogota,", "manual; tests, generate-config,", "upload, deploy (one retry)"], CI, size=11)
    s.box(880, 650, 400, 110, "Repository secrets", ["RAPYD_ACCESS_KEY", "RAPYD_SECRET_KEY", "read only by the workflow"], STORAGE, size=11)
    s.box(1330, 650, 420, 110, "config.json", ["Colombia checkouts per language,", "active card brands per country,", "Rapyd icons that load (HEAD check)"], STORAGE, size=11)
    s.arrow([(150, 650), (150, 460)]); s.badge(150, 565, 5)
    s.arrow([(880, 705), (830, 705)]); s.badge(855, 705, 6)
    s.arrow([(430, 705), (380, 705)]); s.badge(405, 705, 7)
    s.arrow([(780, 650), (780, 620), (905, 620), (905, 260), (940, 260)], color=CI[1]); s.badge(905, 440, 8, CI[1])
    s.arrow([(1330, 760), (1330, 770), (215, 770), (215, 760)], dashed=True, color=STORAGE[1]); s.label(700, 776, "published with the page", color=STORAGE[1])
    # ---- ci/cd
    s.zone(30, 810, 1740, 230, "CI / CD", "one workflow for the page; the Worker is deployed by hand")
    stages = [
        (9, "Trigger", ["push to main, cron", "05:17 Bogota, or", "workflow_dispatch"]),
        (10, "Unit tests", ["node --test: request", "signing and Worker", "routes (mocked)"]),
        (11, "generate-config", ["Rapyd: checkouts, cards,", "required_fields; on", "failure keep last one"]),
        (12, "Build + upload", ["copy index.html and", "logos/, upload the", "Pages artifact"]),
        (13, "deploy-pages", ["wait 30 s and retry", "once; red job if", "Rapyd failed"]),
    ]
    x = 50
    for i, (n, t, ls) in enumerate(stages):
        s.box(x, 870, 250, 110, t, ls, CI, size=11)
        s.badge(x + 15, 870, n, CI[1])
        if i < len(stages) - 1:
            s.arrow([(x + 250, 925), (x + 275, 925)], color=CI[1])
        x += 275
    s.box(1430, 870, 320, 110, "Worker deploy", ["npx wrangler deploy from", "worker/ on a laptop", "(not part of CI)"], EXTERNAL, size=11)
    s.badge(1445, 870, 14)
    s.text(50, 1015, "Browser checks (Playwright) are run by hand against the live site; CI runs unit tests only.", 12, "normal", "#333")
    # ---- legend
    steps = [
        (1, "The visitor opens the store page; it lives in the browser and keeps only country and language (localStorage) and the 3DS payment id (sessionStorage)."),
        (2, "Every live call goes to the Worker as JSON. CORS lets only oa-rr.github.io read the answers; the Worker sets the amount, never the browser."),
        (3, "The Worker signs each Rapyd request with HMAC-SHA256 (an empty body is signed as ''), and returns a trace with the key and card masked."),
        (4, "The page loads Rapyd's hosted checkout or its Toolkit iframe with a checkout id; 3DS and APM redirects come back to the page with ?estado=."),
        (5, "GitHub Pages serves index.html, logos/ and config.json."),
        (6, "Only the workflow reads the repository secrets; the page and the repo never hold keys."),
        (7, "The workflow publishes the site to Pages."),
        (8, "generate-config.mjs calls Rapyd directly (Colombia checkouts, card brands and required_fields for 7 countries)."),
        (9, "The workflow runs on every push to main, every day at 05:17 Bogota and by hand."),
        (10, "Unit tests cover request signing and every Worker route with Rapyd mocked."),
        (11, "If Rapyd fails, the last published config.json is kept and the job ends red so someone looks."),
        (12, "The site is a static copy: no build step."),
        (13, "deploy-pages sometimes misses the artifact right after upload, so it retries once."),
        (14, "The Worker is not deployed by CI: a change under worker/ goes live only after npx wrangler deploy."),
    ]
    bottom = s.legend(1070, ITEMS, steps, cols=2, wrap=110)
    s.save(path, bottom)

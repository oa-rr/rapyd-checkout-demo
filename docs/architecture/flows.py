from _lib import *

ITEMS = [("Browser (store page)", INTERNAL, False), ("Worker", PUBLIC, False), ("Rapyd sandbox", MONEY, False),
         ("Rapyd UI in the browser", EXTERNAL, False), ("Failure path", ("#ffffff", "#c0392b"), True)]
W, GAP = 260, 30


def lane(s, y, title, sub, steps, fails, n0):
    """One flow: a row of boxes joined by numbered arrows, failure exits as red dashed boxes below."""
    s.zone(30, y, 1740, 330, title, sub)
    x = 50
    for i, (t, ls, st) in enumerate(steps):
        s.box(x, y + 70, W, 120, t, ls, st, size=11)
        if i < len(steps) - 1:
            s.arrow([(x + W, y + 130), (x + W + GAP, y + 130)])
            s.badge(x + W + GAP / 2, y + 112, n0 + i)
        x += W + GAP
    for col, t, ls in fails:
        fx = 50 + col * (W + GAP)
        s.box(fx, y + 230, W, 80, t, ls, ("#ffffff", "#c0392b"), dash=True, size=11)
        s.arrow([(fx + W / 2, y + 190), (fx + W / 2, y + 230)], color="#c0392b", dashed=True)
    return n0 + len(steps) - 1  # next free badge number


def build(path):
    s = Svg("flows", 1800, 1900, "LATAM SE Store: payment flows",
            "What each option does, step by step, and where it can fail. Every Rapyd call goes through the Worker; nothing retries by itself.")
    n = 1
    n = lane(s, 110, "1. DIRECT CARD (API)", "merchant handles card data (PCI DSS Level 1)", [
        ("GET /required", ["page asks the Worker for", "the card type it will charge", "and that type's fields"], INTERNAL),
        ("Type + required_fields", ["Visa, not restricted, voidable", "first; cached per isolate"], PUBLIC),
        ("Card form", ["only fields Rapyd marks", "required (MX hides name,", "PE asks document)"], INTERNAL),
        ("POST /payments", ["amount fixed per country;", "customer created if required;", "3d_required, installments"], PUBLIC),
        ("POST /v1/payments", ["CLO paid, or ACT when", "capture=false, or ACT +", "redirect_url for 3DS"], MONEY),
        ("Result on the page", ["3DS: id kept in sessionStorage,", "redirect, return, then", "GET /payments/:id"], INTERNAL),
    ], [(2, "400 from the Worker", ["bad_card, bad_fields or", "missing_fields: no Rapyd call"]),
        (4, "Rapyd declines", ["502 with the trace; the page", "shows Rapyd's message"])], n)
    n = lane(s, 460, "2. TOOLKIT OR HOSTED PAGE, ANY METHOD", "Rapyd's UI collects the payment details", [
        ("Choose an option", ["one Toolkit, digital wallets,", "one button per method,", "or the hosted page link"], INTERNAL),
        ("POST /checkout", ["category filter per button;", "capture only on card-only", "checkouts"], PUBLIC),
        ("POST /v1/checkout", ["returns the checkout id", "and redirect_url"], MONEY),
        ("Toolkit iframe", ["mounted right under the", "chosen button; one instance", "at a time"], EXTERNAL),
        ("Toolkit event", ["success, failure or pending", "(APM: status ACT)"], EXTERNAL),
        ("Result on the page", ["pending APM shows", "Complete payment"], INTERNAL),
    ], [(2, "Rapyd rejects the checkout", ["502 with the trace, e.g. capture", "on a non-card checkout"]),
        (4, "Payment failure event", ["the page shows the error", "from the Toolkit"])], n)
    n = lane(s, 810, "3. COMPLETE A PENDING APM (SANDBOX)", "simulates the shopper paying at the bank, wallet or cash point", [
        ("Complete payment", ["button in the operations", "panel for APM status ACT"], INTERNAL),
        ("POST /payments/:id/complete", ["Worker reads the payment", "to learn its category"], PUBLIC),
        ("GET /v1/payments/:id", ["payment_method_type_", "category, codes, amount"], MONEY),
        ("Params by category", ["bank_redirect: rapyd/success", "bank_transfer: code, amount", "cash, ewallet: none"], PUBLIC),
        ("completePayment", ["POST /v1/payments/", "completePayment"], MONEY),
        ("Checkout updated", ["status CLO in the checkout", "message and the panel"], INTERNAL),
    ], [(1, "400 not_apm", ["cards cannot be completed"]),
        (4, "Rapyd refuses", ["502 with the trace; the", "panel shows the message"])], n)
    n = lane(s, 1160, "4. CAPTURE, VOID, REFUND", "on the payment the page just made", [
        ("Operations panel", ["buttons by state: capture", "and void when authorized,", "refund when paid"], INTERNAL),
        ("POST /payments/:id/op", ["capture | cancel | refund;", "id must match payment_", "plus 32 hex"], PUBLIC),
        ("Rapyd call", ["capture: POST .../capture (body '')", "void: DELETE /v1/payments/:id", "(is_cancelable types only)", "refund: POST /v1/refunds (full)"], MONEY),
        ("Checkout updated", ["new status in the checkout", "message and the panel"], INTERNAL),
    ], [(1, "404 bad id", ["malformed payment id:", "no Rapyd call"]),
        (2, "Rapyd refuses", ["502 with the trace; the", "panel shows the message"])], n)
    steps = [
        (1, "The page asks the Worker which card type it will charge."),
        (2, "The Worker picks it (Visa, not restricted, voidable first) and returns that type's required_fields."),
        (3, "The shopper fills only the required fields; the browser sends them to the Worker (sandbox only)."),
        (4, "The Worker builds POST /v1/payments from required_fields, with the amount fixed per country."),
        (5, "Rapyd answers paid, authorized or 3DS; the page shows it and opens the operations panel."),
        (6, "Picking an option asks the Worker for a checkout (filtered to one category per button)."),
        (7, "The Worker creates it at Rapyd."),
        (8, "The page mounts Rapyd's Toolkit with the checkout id (or opens the hosted page)."),
        (9, "The shopper pays inside Rapyd's iframe; the Toolkit fires an event in the page."),
        (10, "The page shows the result; a pending APM gets the Complete payment button."),
        (11, "Complete payment calls the Worker with the payment id."),
        (12, "The Worker reads the payment to learn its category."),
        (13, "It picks param1/param2 for that category."),
        (14, "It calls completePayment."),
        (15, "The checkout and the panel show the new status (CLO)."),
        (16, "Capture, void or refund calls the Worker with the payment id."),
        (17, "The Worker makes the matching Rapyd call."),
        (18, "The checkout and the panel show the new status."),
        (19, "Known gaps: a double click creates two payments (new idempotency key per call); the Worker does not check that an id came from this demo; refunds are always full."),
    ]
    bottom = s.legend(1510, ITEMS, steps, cols=2, wrap=110)
    s.save(path, bottom)

# Arquitectura

Diagramas sacados del código actual (`index.html`, `worker/index.mjs`, `scripts/*.mjs`, `.github/workflows/pages.yml`, `worker/wrangler.toml`). Todo corre contra el **sandbox** de Rapyd.

## 1. Contexto

```mermaid
flowchart LR
  se([Sales engineer / cliente en demo])
  page[LATAM SE Store<br/>GitHub Pages]
  worker[API del demo<br/>Cloudflare Worker]
  gha[GitHub Actions<br/>pages.yml]
  rapyd[(Rapyd sandbox API)]
  rapydui[Rapyd checkout alojado<br/>y Toolkit iframe]
  portal[Rapyd Client Portal<br/>Payment Links]

  se -->|navega| page
  page -->|fetch JSON, CORS| worker
  worker -->|HMAC firmado| rapyd
  page -->|carga script y iframe| rapydui
  page -->|enlaza| portal
  gha -->|HMAC firmado, diario| rapyd
  gha -->|publica index.html, logos, config.json| page
  rapydui -->|redirige con estado| page
```

Qué muestra: quién habla con quién. Las llaves de Rapyd solo existen en el Worker (secretos de Cloudflare) y en GitHub Actions (secretos del repo); el navegador nunca las ve.
Fuentes: `index.html` (meta `api-base`), `worker/index.mjs`, `.github/workflows/pages.yml`.
Huecos: los Payment Links se crean a mano en el Client Portal; no hay código que los cree.

## 2. Contenedores y despliegue

```mermaid
flowchart TB
  subgraph gh[GitHub]
    repo[Repo oa-rr/rapyd-checkout-demo]
    secrets[Secretos RAPYD_ACCESS_KEY<br/>RAPYD_SECRET_KEY]
    gha[Workflow pages.yml]
    pages[GitHub Pages<br/>index.html, logos/, config.json]
  end
  subgraph cf[Cloudflare]
    wsecrets[Secretos del Worker]
    worker[rapyd-checkout-demo-api<br/>workers.dev]
  end
  browser[Navegador]
  rapyd[(sandboxapi.rapyd.net)]

  repo --> gha
  secrets --> gha
  gha -->|generate-config.mjs| rapyd
  gha -->|upload + deploy| pages
  wsecrets --> worker
  browser --> pages
  browser -->|solo origen oa-rr.github.io| worker
  worker --> rapyd
```

Qué muestra: dos despliegues independientes. Pages se publica con cada push a `main`, a diario (05:17 Bogotá) y a mano; el Worker se publica a mano con `npx wrangler deploy` desde `worker/`.
Fuentes: `.github/workflows/pages.yml`, `worker/wrangler.toml`.
Huecos: el Worker no se despliega desde CI; un cambio en `worker/` que llega a `main` no queda vivo hasta el próximo `wrangler deploy`.

## 3. Componentes

```mermaid
flowchart LR
  subgraph page[index.html]
    ui[Selector país, idioma, opción]
    form[Formulario de tarjeta<br/>desde required_fields]
    tk[Montaje del Toolkit<br/>uno, billeteras, por medio]
    ops[Panel de operaciones<br/>capturar, anular, reembolsar, completar]
    dev[Vista técnica<br/>trazas y eventos]
  end
  subgraph w[worker/index.mjs]
    methods[GET /methods]
    required[GET /required]
    checkout[POST /checkout]
    payments[POST /payments]
    opsr[POST /payments/:id/capture, cancel, refund, complete<br/>GET /payments/:id]
    sign[rapyd: firma HMAC y traza enmascarada]
  end
  ui --> methods
  form --> required
  form --> payments
  tk --> checkout
  ops --> opsr
  methods & required & checkout & payments & opsr --> sign
  sign --> dev
```

Qué muestra: cada ruta del Worker y qué parte de la página la usa. Toda llamada a Rapyd pasa por `rapyd()`, que firma y devuelve una traza con la llave enmascarada y la tarjeta oculta (`maskBody`), que la vista técnica pinta.
Fuentes: `worker/index.mjs` (rutas desde la línea `export default`), `index.html` (`api()`, `renderOps`, `mountToolkit`, `renderCardForm`).
Huecos: `/methods` y `required_fields` se guardan en memoria del isolate sin vencimiento; un cambio en Rapyd se ve cuando Cloudflare recicla el isolate.

## 4. Datos

No hay base de datos. Los datos viven en Rapyd y en `config.json`; el navegador solo guarda país e idioma (`localStorage`) y el id del pago durante el viaje de 3DS (`sessionStorage`).

```mermaid
erDiagram
  CONFIG_JSON ||--o{ CARD_INFO : "cards por país"
  CONFIG_JSON ||--o{ CHECKOUT : "checkouts de CO por idioma"
  CARD_INFO ||--o{ BRAND : brands
  CARD_INFO ||--|| REQUIRED_FIELDS : required
  PAYMENT_METHOD_TYPE ||--|| REQUIRED_FIELDS : "GET required_fields"
  CHECKOUT ||--o| PAYMENT : "pago creado en la página"
  CUSTOMER ||--o{ PAYMENT : "solo si el tipo lo exige"
  PAYMENT ||--o{ REFUND : "POST /v1/refunds"
  PAYMENT }o--|| PAYMENT_METHOD_TYPE : type

  BRAND { string brand string_list types string_list cancelable string_list wallets }
  REQUIRED_FIELDS { string type list fields list payment_method_options }
  PAYMENT { string id string status bool captured string redirect_url }
  CHECKOUT { string id string redirect_url }
```

Qué muestra: las entidades de Rapyd que el demo crea o lee, y la forma de `config.json`.
Fuentes: `scripts/generate-config.mjs`, `scripts/rapyd.mjs` (`activeCards`), `worker/index.mjs`.
Huecos: el demo no guarda historial; si se recarga la página, el pago en curso se pierde (salvo el regreso de 3DS).

## 5. Flujos

### 5.1 Tarjeta directa por API, con 3DS y fallos

```mermaid
sequenceDiagram
  participant B as Navegador
  participant W as Worker
  participant R as Rapyd sandbox
  B->>W: GET /required?country
  W->>R: GET payment_methods/countries, required_fields (cache)
  W-->>B: type + campos requeridos
  B->>W: POST /payments {type, card, extra, capture, three_ds}
  alt tarjeta o campos inválidos
    W-->>B: 400 bad_card / bad_fields / missing_fields
  end
  opt el tipo exige customer
    W->>R: POST /v1/customers
  end
  W->>R: POST /v1/payments (monto fijado por el servidor)
  alt Rapyd rechaza
    R-->>W: ERROR
    W-->>B: 502 + traza, la página muestra el mensaje
  else 3DS pedido
    R-->>W: ACT + redirect_url
    W-->>B: payment
    B->>B: guarda id en sessionStorage
    B->>R: redirige a 3DS
    R-->>B: vuelve con estado
    B->>W: GET /payments/:id
  else aprobado
    R-->>W: CLO o ACT (capture=false)
    W-->>B: payment, aparece el panel de operaciones
  end
```

Qué muestra: el camino del dinero con tarjeta y sus salidas de error. No hay reintento automático: cada intento es un clic.
Fuentes: `worker/index.mjs` (`/required`, `/payments`, `buildCardPayment`, `defaultCardType`), `index.html` (submit del formulario, `pending3ds`).
Huecos: la cabecera `idempotency` es nueva en cada llamada, así que un doble clic crea dos pagos; el sandbox rechaza por monto, no por número de tarjeta, y el monto es fijo por país.

### 5.2 Medio alternativo pendiente y Complete payment

```mermaid
sequenceDiagram
  participant B as Navegador
  participant W as Worker
  participant T as Toolkit iframe
  participant R as Rapyd sandbox
  B->>W: POST /checkout {country, category}
  W->>R: POST /v1/checkout (sin capture si no es solo tarjeta)
  W-->>B: checkout id
  B->>T: monta el Toolkit bajo el botón elegido
  T->>R: crea el pago
  T-->>B: onCheckoutPaymentPending (ACT)
  B->>B: muestra pendiente y botón Completar pago
  B->>W: POST /payments/:id/complete
  W->>R: GET /v1/payments/:id (categoría)
  alt no es APM
    W-->>B: 400 not_apm
  else APM
    W->>R: POST /v1/payments/completePayment {token, param1, param2}
    R-->>W: CLO
    W-->>B: resultado, el checkout pasa a pagado
  end
```

Qué muestra: cómo se simula que el cliente pagó en el banco, la billetera o el punto de efectivo.
Fuentes: `worker/index.mjs` (`/checkout`, `/payments/:id/complete`), `index.html` (`mountToolkit`, eventos del Toolkit, `runOp`).
Huecos: los campos de cada APM los pide el iframe de Rapyd; implementarlos de forma nativa es un TODO en `index.html`. No hay webhooks: el estado se lee al operar.

### 5.3 Capturar, anular, reembolsar

```mermaid
sequenceDiagram
  participant B as Navegador
  participant W as Worker
  participant R as Rapyd sandbox
  B->>W: POST /payments/:id/capture | cancel | refund
  alt capture
    W->>R: POST /v1/payments/:id/capture (cuerpo vacío firmado como '')
  else cancel
    W->>R: DELETE /v1/payments/:id
  else refund
    W->>R: POST /v1/refunds {payment}
  end
  alt OK
    W-->>B: resultado, se actualizan checkout y panel
  else error
    W-->>B: 502 + traza, mensaje de Rapyd
  end
```

Qué muestra: las operaciones sobre un pago. Anular solo aparece para tipos que Rapyd marca `is_cancelable`.
Fuentes: `worker/index.mjs`, `index.html` (`renderOps`, `runOp`).
Huecos: el reembolso es siempre total; el Worker no comprueba que el id pertenezca a un pago creado por el demo.

### 5.4 Generación diaria de `config.json`

```mermaid
sequenceDiagram
  participant G as GitHub Actions
  participant R as Rapyd sandbox
  participant P as GitHub Pages
  G->>G: node --test (firma y Worker)
  G->>R: checkouts de CO, métodos y required_fields de los 7 países
  alt Rapyd falla
    G->>P: descarga el último config.json publicado
    G->>P: publica con ese config
    G->>G: job en rojo (aviso visible)
  else OK
    G->>P: publica index.html, logos/, config.json nuevo
  end
  opt deploy-pages no ve el artefacto
    G->>G: espera 30 s y reintenta una vez
  end
```

Qué muestra: de dónde sale `config.json` y qué pasa si Rapyd o Pages fallan.
Fuentes: `.github/workflows/pages.yml`, `scripts/generate-config.mjs`.
Huecos: si ya no existe un `config.json` publicado, la página muestra el aviso de configuración.

## 6. CI/CD

```mermaid
flowchart LR
  push[push a main] --> wf
  cron[cron diario] --> wf
  manual[workflow_dispatch] --> wf
  wf[pages.yml] --> test[Pruebas node --test]
  test --> gen[generate-config.mjs]
  gen -->|falla| keep[Conserva último config.json]
  gen -->|ok| build
  keep --> build[Copia index.html y logos]
  build --> upload[upload-pages-artifact]
  upload --> deploy[deploy-pages + 1 reintento]
  dev[Desarrollador] -->|npx wrangler deploy| worker[Cloudflare Worker]
```

Qué muestra: el único pipeline (Pages) y el despliegue manual del Worker.
Fuentes: `.github/workflows/pages.yml`, `worker/wrangler.toml`.
Huecos: no hay pruebas de navegador en CI; se verifican a mano con Playwright.

## Cómo mantener esto al día

- Al agregar o cambiar una ruta del Worker, actualiza los diagramas 3 y 5.
- Al tocar `pages.yml` o `wrangler.toml`, actualiza los diagramas 2 y 6.
- Valida con `npx -y @mermaid-js/mermaid-cli -i docs/architecture.md -o /tmp/arch.md` antes de hacer push.

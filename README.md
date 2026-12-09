# rapyd-checkout-demo

Demo de checkout **sandbox** de Rapyd ("LATAM SE Store") para el equipo de sales engineering, publicada en GitHub Pages. Países: AR, BR, CL, CO, MX, PA, PE.

- `index.html`: tienda "LATAM SE Store" en el paso de pago (link alojado, Toolkit con todos los medios, Toolkit de billeteras digitales, Toolkit por medio, tarjeta directa por API con capture y 3DS, y capturar/anular/reembolsar/completar pago), en ES/EN/PT, con una vista técnica a la derecha (petición firmada, respuesta de Rapyd, código del Toolkit y eventos en vivo). Lee `config.json`.
- `scripts/generate-config.mjs`: crea los checkouts de Colombia con `POST /v1/checkout` y guarda, por país, las tarjetas activas hoy y sus campos requeridos; escribe `config.json`.
- `worker/`: Cloudflare Worker (sandbox) que firma las llamadas en vivo: checkouts por país, pago directo, capture, void, refund y complete payment.
- `.github/workflows/pages.yml`: corre diario, a mano y en cada push; publica en Pages. Si Rapyd falla, mantiene el último `config.json` y el job queda en rojo.

Única configuración: los secretos `RAPYD_ACCESS_KEY` y `RAPYD_SECRET_KEY` (llaves del sandbox). No hay llaves en el repo ni en la página.

Arquitectura (diagramas de contexto, despliegue, componentes, datos, flujos y CI/CD): [docs/architecture.md](docs/architecture.md).

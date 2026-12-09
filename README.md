# rapyd-checkout-demo

Demo de checkout **sandbox** de Rapyd para Colombia (COP) de "Alejo's Store", publicada en GitHub Pages.

- `index.html`: tienda "Alejo's Store" en el paso de pago (link alojado, Toolkit con todos los medios, Toolkit por medio), en ES/EN/PT, con una vista técnica a la derecha (petición firmada, respuesta de Rapyd, código del Toolkit y eventos en vivo). Lee `config.json`.
- `scripts/generate-config.mjs`: crea los checkouts con `POST /v1/checkout` (firmado) y escribe `config.json`.
- `.github/workflows/pages.yml`: corre diario, a mano y en cada push; publica en Pages. Si Rapyd falla, mantiene el último `config.json` y el job queda en rojo.

Única configuración: los secretos `RAPYD_ACCESS_KEY` y `RAPYD_SECRET_KEY` (llaves del sandbox). No hay llaves en el repo ni en la página.

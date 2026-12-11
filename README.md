# game-fw-config

Remote config para juegos del framework. Los JSON
de este repo se sirven via **jsDelivr CDN** y los
clientes los consumen en caliente (kill-switch,
batching, allow/block lists, etc.) sin necesidad
de redeploy.

> Renombrar este archivo a `README.md` una vez que
> lo copies al repo nuevo (el scaffold lo trae como
> `REPO-README.md` para no pisar el README del
> scaffold cuando vives en este monorepo).

## Layout

```
game-fw-config/
├── v1/
│   └── snake-classic/
│       ├── prod.json   # produccion (100% devices)
│       ├── beta.json   # opt-in via env var
│       └── dev.json    # solo dev builds
├── schemas/
│   └── snake-classic.schema.json
├── scripts/
│   └── validate.mjs
├── .github/workflows/
│   └── publish.yml
└── package.json
```

## URL publica (jsDelivr)

```
https://cdn.jsdelivr.net/gh/<user>/game-fw-config@main/v1/snake-classic/prod.json
```

Con tag inmutable:

```
https://cdn.jsdelivr.net/gh/<user>/game-fw-config@v1.0.0/v1/snake-classic/prod.json
```

## Publicar un cambio

1. Abrir PR modificando el JSON correspondiente.
2. CI valida contra `schemas/snake-classic.schema.json`.
3. Review + merge a `main`.
4. El workflow purga la cache de jsDelivr de los
   archivos modificados en ~60s.

## Kill-switch de emergencia

Apagar UN destino (no toca a los demas ni a que
eventos emite el juego):

```json
{
  "schemaVersion": 1,
  "analytics": {
    "providers": { "posthog": { "enabled": false } }
  }
}
```

Silenciar el juego ENTERO (allowlist vacia: no sale
ni un evento por ningun destino):

```json
{
  "schemaVersion": 1,
  "analytics": { "eventPolicy": { "allowedEvents": [] } }
}
```

⚠️ ADR-030: la allowlist/blocklist es **una sola y
del juego** (`analytics.eventPolicy`). Un destino
—`analytics.providers.<id>`— solo declara `enabled`
y `batching`. Si le metes `allowedEvents` o
`blockedEvents`, el cliente **descarta ese subarbol
entero** y ese destino se queda con los valores del
bundle: los dos destinos tienen que ver siempre los
mismos eventos o sus dashboards no se pueden
comparar.

Commitea a `main` y espera al purge (o ejecuta
`curl "https://purge.jsdelivr.net/gh/<user>/game-fw-config@main/v1/snake-classic/prod.json"`).

## Relacion con el juego

- Cliente generico:
  `src/modules/remote-config/` (en el repo del
  framework).
- Consumidor: `src/games/snake-classic/core/analytics/`.
- Guia de setup y operacion:
  `docs/platform/remote-config-setup-github.md`
  (repo framework).
- Referencia de campos:
  `docs/analytics/remote-config-proposal.md`
  (repo framework).

## Validar localmente

```bash
npm install
npm run validate
```

## Claves invariantes entre canales

`dev`, `beta` y `prod` de un juego **comparten emparejamiento** (el mismo
AppId de Photon, el mismo hall de la nube). Una clave que decide en qué
bolsa juega un dispositivo, o a quién ve en el hall, y que difiere entre
canales, parte a los jugadores en dos halls que no se ven: cada uno ve el
suyo vacío y juega contra la IA. Pasó en dic-2026 con
`mp.authority.mode` de snake-classic (prod sin escribirla = `local-host`,
beta `auto`).

El schema generado las marca con `x-channel-invariant` (la lista en la
raíz; `true` y el `default` en cada nodo) desde
`remoteConfigRegistry.channelInvariant` del juego, y `validate.mjs` falla
si una vale distinto en algún canal. Se compara el valor **efectivo**: no
escribir la clave cuenta como su default. Lógica y tests:
`scripts/lib/channel-invariants.mjs`. Arreglo: escribir el **mismo** valor
en todos los canales (desde el repo principal,
`pnpm remote-config:invariants` dice cuál y `pnpm remote-config:promote`
copia la sección).

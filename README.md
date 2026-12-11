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

## Población de multijugador: por canal, invariantes y claves de bolsa

**Canon (decisión de Antonio, 2026-12-11; ADR-109 § 0 del repo
principal)**: `dev`, `beta` y `prod` de un juego son **entornos de usuarios
aparte** en el multijugador, sin declarar nada. Solo un juego que lo
declara **comparte** emparejamiento entre canales (hoy solo
`snake-classic`: el mismo AppId de Photon, el mismo hall de la nube); su
schema lleva `x-channels-share-population: true`.

**Claves invariantes entre canales** (solo en un juego que comparte): el
schema generado las marca con `x-channel-invariant` (la lista en la raíz;
`true` y el `default` en cada nodo) desde
`remoteConfigRegistry.channelInvariant` del juego y el campo del framework.
Una clave que decide en qué bolsa juega un dispositivo, o a quién ve en el
hall, y que difiere entre canales, parte a los jugadores en dos halls que no
se ven: cada uno ve el suyo vacío y juega contra la IA (dic-2026,
`mp.authority.mode` de snake-classic: prod sin escribirla = `local-host`,
beta `auto`). `validate.mjs` falla (FAIL) si:

- vale distinto en algún canal (se compara el valor **efectivo**: no
  escribirla cuenta como su default);
- vale lo mismo en todos pero **no es su `default`** (un dispositivo que
  arranca SIN config elegiría otra bolsa: `coldStartDivergences`);
- algún canal **no la escribe**: «ausente = default» vale para la build de
  hoy, pero una ya instalada aplica el default de SU release (Snake pasó de
  `local-host` a `auto`). ❌ El botón «restablecer» del dashboard sobre una
  de estas claves.

**Claves de bolsa** (`x-mp-pool-key`, en TODO juego multijugador, también
uno por canal): la clave que elige la bolsa (el modo de autoridad) tiene
que estar ESCRITA en cada canal y valer su `default` (`poolKeyProblems`).

Lógica y tests: `scripts/lib/channel-invariants.mjs`. Arreglo: escribir el
valor EXPLÍCITO en los JSON de todos los canales en UN commit (desde el
repo principal, `pnpm remote-config:invariants` dice cuál).

**Vuelta atrás consciente** (p. ej. el modo de autoridad de Snake a
`local-host` con el default en `auto`): `validate.mjs` acepta el escape
auditable `REMOTE_CONFIG_ALLOW_CHANNEL_SPLIT="<motivo>"` (lo que parte la
población pasa a WARN con el motivo; un schema incoherente sigue en FAIL).
⚠️ El CI de este repo (`publish.yml`) NO lleva la variable: en ese estado
`main` sale en rojo y su job `purge` no corre — purga a mano desde el repo
principal con `pnpm purge:remote-config`. Procedimiento completo:
`docs/platform/mp-authority-playbook.md` § 6 del repo principal.

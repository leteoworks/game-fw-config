// Claves INVARIANTES ENTRE CANALES: rutas que tienen que valer lo mismo en
// dev, beta y prod de un juego cuyos canales COMPARTEN la poblacion de
// emparejamiento (hoy solo snake-classic, marcado
// `x-channels-share-population`; el canon del framework desde el
// 2026-12-11 es una poblacion POR CANAL, y ahi no hay invariantes: el mismo
// AppId de Photon, el mismo hall de la nube, solo en el que comparte). Una
// clave asi que difiere parte a los jugadores en dos bolsas que no se ven, y
// cada mitad ve su hall vacio: indistinguible de "no hay nadie jugando".
//
// Caso que lo origino (dic-2026, snake-classic): prod.json no escribia
// `mp.authority.mode` (default `local-host` → Photon) y beta.json decia
// `auto` (→ la nube). Las builds iOS (canal prod) y las Android (canal
// beta) nunca se encontraron: cada una jugaba contra la IA.
//
// Este repo NO puede importar los contratos zod del juego (viven en el
// superproyecto), asi que la marca viaja en el schema GENERADO desde ellos
// (`pnpm gen:remote-config-schema`): la lista en la raiz
// (`x-channel-invariant`) y, en cada nodo marcado, su `default`. Con eso se
// compara el valor EFECTIVO —lo que ve el juego—, no los bytes: un canal que
// no escribe la clave cuenta con su default, que es justo el caso de arriba.
//
// Lo mismo, con los contratos de verdad, lo comprueba en el superproyecto
// `pnpm remote-config:invariants` (pre-push y antes de
// `publish:remote-config`); este es el camino que no pasa por alli (la
// consola de operacion y el CI de este repo).

export const CHANNEL_INVARIANT_KEY = 'x-channel-invariant';

// Marca de la RAIZ del schema de un juego cuyos canales COMPARTEN poblacion
// de emparejamiento (hoy solo snake-classic; el canon del framework, desde
// el 2026-12-11, es una poblacion POR CANAL y ahi las invariantes no
// aplican). Con ella, ademas de no partirse entre canales, el valor
// publicado de cada clave invariante tiene que ser su `default`: un
// dispositivo que arranca SIN config elige con el default, y si difiere de
// lo publicado acaba en otra bolsa que el resto (ver `coldStartDivergences`).
export const CHANNELS_SHARE_POPULATION_KEY = 'x-channels-share-population';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Sub-esquema de la propiedad `key`, mirando tambien las ramas `anyOf` /
 * `oneOf` (un objeto nullable llega como `anyOf [objeto, null]`).
 */
function childSchema(node, key) {
  const direct = isObject(node?.properties) ? node.properties[key] : undefined;
  if (isObject(direct)) return direct;
  for (const list of ['anyOf', 'oneOf']) {
    const branches = Array.isArray(node?.[list]) ? node[list] : [];
    for (const branch of branches) {
      const hit = isObject(branch) ? childSchema(branch, key) : null;
      if (hit !== null) return hit;
    }
  }
  return null;
}

/**
 * Valor EFECTIVO de una ruta con puntos: el escrito en `data` o, si falta
 * en algun tramo, el `default` del schema en ese tramo (y se sigue bajando
 * por el). Asi trata el juego un canal que no escribe la clave.
 *
 * @returns {{ found: boolean, value?: unknown, written?: boolean }}
 *   `found: false` si el schema no tiene la ruta.
 */
export function effectiveValueAt(schema, data, path) {
  let node = schema;
  let value = data;
  let written = true;
  for (const key of path.split('.')) {
    const child = childSchema(node, key);
    if (child === null) return { found: false };
    let next = isObject(value) ? value[key] : undefined;
    if (next === undefined) {
      written = false;
      if ('default' in child) next = structuredClone(child.default);
    }
    node = child;
    value = next;
  }
  return { found: true, value, written };
}

/** JSON con las claves ordenadas: igualdad por valor, no por orden. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  const text = JSON.stringify(value);
  return text === undefined ? 'undefined' : text;
}

/**
 * Compara las rutas invariantes de un juego entre sus canales.
 *
 * @param {object} schema el schema generado del juego.
 * @param {Record<string, unknown>} byChannel `{ dev: {...}, beta: {...} }`.
 * @returns {{
 *   declared: string[] | null,
 *   checked: number,
 *   splits: Array<{ path: string, values: Array<{ channel: string,
 *     value: unknown, written: boolean }> }>,
 *   problems: string[],
 * }} `declared: null` = el schema no trae la marca (juego sin declaracion o
 *   schema anterior al mecanismo). `problems`: marcas incoherentes del
 *   propio schema (ruta inexistente o sin marcar en su nodo).
 */
export function channelSplits(schema, byChannel) {
  const declared = schema?.[CHANNEL_INVARIANT_KEY];
  // Una lista VACIA es «sin declaracion»: «0 claves iguales» no puede
  // pasar por un visto bueno (el generador ya no la emite).
  if (!Array.isArray(declared) || declared.length === 0) {
    return { declared: null, checked: 0, splits: [], problems: [] };
  }
  const channels = Object.keys(byChannel).sort();
  const splits = [];
  const problems = [];
  let checked = 0;
  for (const path of declared) {
    if (typeof path !== 'string' || path === '') {
      problems.push(`entrada invalida en ${CHANNEL_INVARIANT_KEY}: ${JSON.stringify(path)}`);
      continue;
    }
    const values = channels.map((channel) => ({
      channel,
      ...effectiveValueAt(schema, byChannel[channel], path),
    }));
    if (values.some((v) => !v.found)) {
      // El schema dice que la ruta es invariante pero no la tiene: o se
      // edito a mano o el generador fallo. No se puede comprobar = FALLO,
      // nunca un visto bueno.
      problems.push(`la ruta ${path} no existe en el schema`);
      continue;
    }
    checked += 1;
    const distinct = new Set(values.map((v) => canonical(v.value)));
    if (distinct.size > 1) {
      splits.push({
        path,
        values: values.map(({ channel, value, written }) => ({
          channel, value, written,
        })),
      });
    }
  }
  return { declared: [...declared], checked, splits, problems };
}

/** Texto del FAIL de un split: clave, valor por canal y arreglo. */
export function describeSplit(gameId, split) {
  const width = Math.max(...split.values.map((v) => v.channel.length));
  const lines = split.values.map((v) =>
    `    ${v.channel.padEnd(width)} = ${canonical(v.value)}`
    + `${v.written ? '' : ' (sin escribir: default del contrato)'}`);
  return `FAIL ${gameId}: ${split.path} NO vale lo mismo en todos los canales\n`
    + `${lines.join('\n')}\n`
    + '  Los canales comparten emparejamiento: con valores distintos los\n'
    + '  jugadores de cada canal acaban en bolsas que no se ven.\n'
    + `  → escribe el MISMO valor de ${split.path} en todos los canales de\n`
    + `    v1/games/${gameId}/ (o, desde el repo principal,\n`
    + `    pnpm remote-config:promote --game=${gameId} --section=`
    + `${split.path.split('.')[0]} ...).`;
}

/** Nodo del schema de una ruta con puntos, o `null`. */
function nodeAt(schema, path) {
  let node = schema;
  for (const key of path.split('.')) {
    node = childSchema(node, key);
    if (node === null) return null;
  }
  return node;
}

/**
 * Claves invariantes cuyo valor EFECTIVO coincide en todos los canales pero
 * NO es el `default` del schema, en un juego que comparte poblacion
 * (`x-channels-share-population: true`). Un dispositivo que decide sin
 * config (primer arranque sin red, modo seguro, cache caducada) ve el
 * default y empareja en otra bolsa que el resto: es una particion, y en
 * un juego con poblacion compartida es un FAIL (canon 2026-12-11). Sin la
 * marca (juego por canal) devuelve `[]`. Un canal partido lo dice
 * `channelSplits`, no esto.
 *
 * @param {object} schema el schema generado del juego.
 * @param {Record<string, unknown>} byChannel `{ dev: {...}, beta: {...} }`.
 * @returns {Array<{ path: string, value: unknown, default: unknown }>}
 */
export function coldStartDivergences(schema, byChannel) {
  if (schema?.[CHANNELS_SHARE_POPULATION_KEY] !== true) return [];
  const declared = schema?.[CHANNEL_INVARIANT_KEY];
  if (!Array.isArray(declared)) return [];
  const channels = Object.keys(byChannel).sort();
  if (channels.length === 0) return [];
  const out = [];
  for (const path of declared) {
    if (typeof path !== 'string' || path === '') continue;
    const node = nodeAt(schema, path);
    if (node === null || !('default' in node)) continue;
    const values = channels.map(
      (channel) => effectiveValueAt(schema, byChannel[channel], path),
    );
    if (values.some((v) => !v.found)) continue;
    const distinct = new Set(values.map((v) => canonical(v.value)));
    if (distinct.size !== 1) continue;
    if (canonical(values[0].value) === canonical(node.default)) continue;
    out.push({ path, value: values[0].value, default: node.default });
  }
  return out;
}

/** Texto del FAIL de un arranque en frio que elegiria otra bolsa. */
export function describeColdStart(gameId, d) {
  return `FAIL ${gameId}: ${d.path} = ${canonical(d.value)} en todos los `
    + `canales, pero su default es ${canonical(d.default)}\n`
    + '  Este juego COMPARTE poblacion entre canales: un dispositivo que\n'
    + '  arranca SIN config elige con el default y empareja en otra bolsa\n'
    + '  que el resto.\n'
    + '  → alinea el default del contrato en el repo principal (y\n'
    + '    regenera el schema) o publica el default en todos los canales.';
}

// Claves que ELIGEN LA BOLSA de emparejamiento (el modo de autoridad del
// multijugador). Concepto DISTINTO de la invariante: existe en TODO juego
// con mas de una bolsa, comparta o no poblacion entre canales, porque la
// clase de bug parte la poblacion DENTRO de cada canal (ADR-109 § 0.4). El
// generador del superproyecto las lista en la raiz del schema y marca el
// nodo (`x-mp-pool-key`). Canal a canal tienen que estar ESCRITAS (una
// build ya instalada aplica el default de SU release, no el de hoy) y
// valer su `default` (un dispositivo sin config elige con el default).
export const MP_POOL_KEY = 'x-mp-pool-key';

/**
 * Claves de bolsa mal publicadas, canal a canal.
 *
 * @param {object} schema el schema generado del juego.
 * @param {Record<string, unknown>} byChannel `{ dev: {...}, beta: {...} }`.
 * @returns {{ declared: string[] | null, checked: number,
 *   problems: Array<{ path: string, channel: string,
 *     kind: 'unwritten' | 'off-default', value: unknown,
 *     default: unknown }> }}
 *   `declared: null` = el schema no trae claves de bolsa.
 */
export function poolKeyProblems(schema, byChannel) {
  const declared = schema?.[MP_POOL_KEY];
  if (!Array.isArray(declared) || declared.length === 0) {
    return { declared: null, checked: 0, covered: 0, problems: [] };
  }
  const channels = Object.keys(byChannel).sort();
  const problems = [];
  // `checked`: las que se comprobaron AQUI canal a canal; `covered`: las que
  // se saltan porque las cubre su invariante en un juego que comparte. Un
  // OK no puede contar estas como «escritas y con su default» (GUA-3-7).
  let checked = 0;
  let covered = 0;
  // En un juego que COMPARTE poblacion, una clave de bolsa que ademas es
  // invariante ya la cubren `channelSplits`, `coldStartDivergences` y
  // `unwrittenInvariants`: no se repite (igual que el repo principal).
  const shared = schema?.[CHANNELS_SHARE_POPULATION_KEY] === true;
  const invariant = Array.isArray(schema?.[CHANNEL_INVARIANT_KEY])
    ? schema[CHANNEL_INVARIANT_KEY]
    : [];
  for (const path of declared) {
    if (typeof path !== 'string' || path === '') continue;
    const node = nodeAt(schema, path);
    if (node === null) {
      problems.push({ path, channel: '*', kind: 'missing' });
      continue;
    }
    if (shared && invariant.includes(path)) {
      covered += 1;
      continue;
    }
    checked += 1;
    for (const channel of channels) {
      const v = effectiveValueAt(schema, byChannel[channel], path);
      if (!v.found) continue;
      if (!v.written) {
        problems.push({
          path, channel, kind: 'unwritten', value: v.value,
          default: node.default,
        });
      } else if (
        'default' in node && canonical(v.value) !== canonical(node.default)
      ) {
        problems.push({
          path, channel, kind: 'off-default', value: v.value,
          default: node.default,
        });
      }
    }
  }
  return { declared: [...declared], checked, covered, problems };
}

/** Texto del FAIL de una clave de bolsa mal publicada en un canal. */
export function describePoolKeyProblem(gameId, p) {
  if (p.kind === 'missing') {
    return `FAIL ${gameId}: ${MP_POOL_KEY}: la ruta ${p.path} no existe en `
      + 'el schema\n  El schema es GENERADO: regeneralo desde el repo '
      + 'principal (pnpm gen:remote-config-schema).';
  }
  if (p.kind === 'unwritten') {
    return `FAIL ${gameId}: ${p.path} elige la bolsa de emparejamiento y `
      + `${p.channel}.json NO la escribe (vale ${canonical(p.value)} por el `
      + 'default de ESTE schema)\n'
      + '  Una build ya instalada aplica el default de SU release, que puede '
      + 'ser otro:\n'
      + '  ese canal quedaria en otra bolsa sin que nadie lo vea.\n'
      + `  → escribe el valor EXPLICITO de ${p.path} en `
      + `v1/games/${gameId}/${p.channel}.json.`;
  }
  return `FAIL ${gameId}: ${p.path} = ${canonical(p.value)} en `
    + `${p.channel}, pero su default es ${canonical(p.default)}\n`
    + '  Elige la bolsa de emparejamiento: un dispositivo de ese canal que '
    + 'decide SIN\n'
    + '  config (primer arranque sin red, modo seguro, cache caducada) crea '
    + 'en otra bolsa\n'
    + '  que el resto del canal (ADR-109 § 0.4).\n'
    + '  → publica el default o cambia el default del contrato en una '
    + 'release (y regenera el schema).';
}

/**
 * Claves invariantes que algun canal NO escribe, en un juego que COMPARTE
 * poblacion (`x-channels-share-population`). «Ausente = default» vale para
 * la build de HOY; una ya instalada aplica el default de SU release (el de
 * Snake paso de `local-host` a `auto`), y ese canal queda en otra bolsa
 * sin que la igualdad entre canales lo vea. Sin la marca, `[]`.
 *
 * @returns {Array<{ path: string, channels: string[] }>}
 */
export function unwrittenInvariants(schema, byChannel) {
  if (schema?.[CHANNELS_SHARE_POPULATION_KEY] !== true) return [];
  const declared = schema?.[CHANNEL_INVARIANT_KEY];
  if (!Array.isArray(declared)) return [];
  const channels = Object.keys(byChannel).sort();
  const out = [];
  for (const path of declared) {
    if (typeof path !== 'string' || path === '') continue;
    const missing = channels.filter((channel) => {
      const v = effectiveValueAt(schema, byChannel[channel], path);
      return v.found && !v.written;
    });
    if (missing.length > 0) out.push({ path, channels: missing });
  }
  return out;
}

/** Texto del FAIL de una invariante sin escribir en algun canal. */
export function describeUnwritten(gameId, u) {
  return `FAIL ${gameId}: ${u.path} es invariante entre canales y no se `
    + `escribe en ${u.channels.join(', ')}\n`
    + '  Este juego COMPARTE poblacion: una build ya instalada aplica el '
    + 'default de SU\n'
    + '  release, y si cambio ese canal queda en otra bolsa (el boton '
    + '«restablecer» del\n'
    + '  dashboard deja la clave asi).\n'
    + `  → escribe el valor EXPLICITO de ${u.path} en `
    + `v1/games/${gameId}/{${u.channels.join(',')}}.json.`;
}

// Escape AUDITABLE para una vuelta atras consciente (la misma variable que
// las puertas del superproyecto: `REMOTE_CONFIG_ALLOW_CHANNEL_SPLIT`). Con
// un MOTIVO no vacio, lo que parte la poblacion (split entre canales,
// arranque en frio, clave de bolsa sin escribir o fuera de su default) pasa
// a AVISO y se imprime el motivo; un schema incoherente sigue fallando.
// ⚠️ El CI de este repo NO lleva la variable: un `main` en ese estado sale
// en rojo y su job `purge` no corre (purga a mano: `pnpm
// purge:remote-config` desde el repo principal).
export const ALLOW_SPLIT_ENV = 'REMOTE_CONFIG_ALLOW_CHANNEL_SPLIT';

/** El motivo del escape, o `null` (vacio o solo espacios no cuenta). */
export function allowSplitReason(env) {
  const raw = env?.[ALLOW_SPLIT_ENV];
  if (typeof raw !== 'string') return null;
  const reason = raw.trim();
  return reason === '' ? null : reason;
}

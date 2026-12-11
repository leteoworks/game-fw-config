// Claves INVARIANTES ENTRE CANALES: rutas que tienen que valer lo mismo en
// dev, beta y prod de un juego, porque los canales comparten la poblacion de
// emparejamiento (el mismo AppId de Photon, el mismo hall de la nube). Una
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
  if (!Array.isArray(declared)) {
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

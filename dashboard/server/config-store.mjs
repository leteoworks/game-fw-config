/**
 * Lectura y escritura de los JSON de configuracion, con validacion.
 *
 * Toda escritura pasa por `saveChannel`, que valida ANTES de tocar el disco.
 * Es deliberado: el CI del repo rechaza un JSON invalido al publicar, asi que
 * dejar guardar algo invalido solo aplaza el error hasta un sitio donde
 * cuesta mas entenderlo (un workflow en rojo, no un aviso en el formulario).
 */

import Ajv from 'ajv/dist/2020.js';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  channelSplits,
  poolKeyProblems,
  unwrittenInvariants,
} from '../../scripts/lib/channel-invariants.mjs';
import { GAMES_DIR, SCHEMAS_DIR } from './paths.mjs';

/** Carpetas de `v1/games/` que NO son juegos. */
const NO_SON_JUEGOS = new Set(['assets']);

/**
 * Ficheros de la carpeta de un juego que NO son un canal: los mismos que
 * salta `scripts/validate.mjs` (`NO_SON_CONFIG`), p. ej. la plantilla de
 * copys de snake.
 */
const NO_SON_CANALES = new Set(['copy-template.json']);

/** Juegos con configuracion publicada, con sus canales. */
export function listGames() {
  const juegos = [];
  for (const nombre of readdirSync(GAMES_DIR).sort()) {
    if (NO_SON_JUEGOS.has(nombre)) continue;
    const dir = join(GAMES_DIR, nombre);
    if (!statSync(dir).isDirectory()) continue;
    const canales = readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !NO_SON_CANALES.has(f))
      .map((f) => f.replace(/\.json$/, ''))
      .sort();
    if (canales.length === 0) continue;
    juegos.push({
      id: nombre,
      channels: canales,
      hasSchema: hasSchema(nombre),
    });
  }
  return juegos;
}

function schemaPath(gameId) {
  return join(SCHEMAS_DIR, `${gameId}.schema.json`);
}

export function hasSchema(gameId) {
  try {
    statSync(schemaPath(gameId));
    return true;
  } catch {
    return false;
  }
}

export function readSchema(gameId) {
  return JSON.parse(readFileSync(schemaPath(gameId), 'utf8'));
}

/**
 * Etiquetas y explicaciones EN ESPANOL del formulario.
 *
 * Viven aparte del schema a proposito: el schema es el CONTRATO (lo que
 * valida el CI) y esto es documentacion de producto. Mezclarlos haria que
 * cada retoque de una frase tocara el fichero que valida las publicaciones.
 *
 * Ausente = el formulario funciona igual, con las claves humanizadas y las
 * descripciones secas del contrato. Es degradacion, no fallo: un juego nuevo
 * puede tener schema y todavia no tener textos.
 */
export function readUi(gameId) {
  try {
    return JSON.parse(readFileSync(
      join(SCHEMAS_DIR, `${gameId}.ui.json`), 'utf8',
    ));
  } catch {
    return null;
  }
}

function channelPath(gameId, channel) {
  return join(GAMES_DIR, gameId, `${channel}.json`);
}

export function readChannel(gameId, channel) {
  return JSON.parse(readFileSync(channelPath(gameId, channel), 'utf8'));
}

/** Todos los canales del juego MENOS el pedido (para marcar diferencias). */
export function readOtherChannels(gameId, channel) {
  const juego = listGames().find((g) => g.id === gameId);
  const otros = {};
  for (const otro of juego?.channels ?? []) {
    if (otro === channel) continue;
    otros[otro] = readChannel(gameId, otro);
  }
  return otros;
}

/**
 * Validadores ya compilados, por juego.
 *
 * ⚠️ NO es una optimizacion: es obligatorio. Ajv indexa los schemas por su
 * `$id`, asi que compilar DOS VECES el mismo lanza «schema with key or id …
 * already exists». Sin esta cache, el primer guardado de la sesion
 * funcionaba y **todos los siguientes fallaban** con un error de Ajv que no
 * se parece en nada a su causa — y encima el sintoma («no se ha escrito
 * nada») era indistinguible de un JSON que no valida.
 *
 * La clave incluye el CONTENIDO del schema para que, si se edita el schema
 * con el dashboard abierto, la siguiente validacion use el nuevo y no una
 * copia vieja.
 */
const validadores = new Map();

function compiledValidator(gameId) {
  const bruto = readFileSync(schemaPath(gameId), 'utf8');
  const cacheado = validadores.get(gameId);
  if (cacheado && cacheado.bruto === bruto) return cacheado.validar;

  // `strict: false` como en `scripts/validate.mjs`: el schema declara
  // `$schema` de draft 2020-12 y lleva anotaciones propias que Ajv no conoce;
  // en modo estricto las rechazaria y no validaria nada.
  const instancia = new Ajv({ allErrors: true, strict: false });
  const validar = instancia.compile(JSON.parse(bruto));
  validadores.set(gameId, { bruto, validar });
  return validar;
}

/** Valida unos datos contra el schema del juego. */
export function validate(gameId, data) {
  if (!hasSchema(gameId)) {
    return { ok: true, errors: [], sinSchema: true };
  }
  const validar = compiledValidator(gameId);
  const ok = validar(data);
  return {
    ok,
    sinSchema: false,
    errors: (validar.errors ?? []).map((e) => ({
      // `instancePath` viene como '/ads/banners/0/ttlMs'; la UI necesita la
      // ruta con puntos para poder resaltar el campo culpable.
      path: e.instancePath.replace(/^\//, '').replaceAll('/', '.'),
      message: e.message,
      params: e.params,
    })),
  };
}

/**
 * Guarda un canal en disco. Devuelve `{ ok, errors }` sin escribir si no
 * valida.
 *
 * ⚠️ Se escribe con `JSON.stringify(…, 2)` + salto final, el MISMO formato
 * que usan los scripts del repo. Si el dashboard formateara distinto, cada
 * guardado produciria un diff gigante de reformateo que enterraria el cambio
 * real en la revision.
 */
export function saveChannel(gameId, channel, data) {
  const resultado = validate(gameId, data);
  if (!resultado.ok) return resultado;

  // Claves INVARIANTES entre canales (`x-channel-invariant` del schema):
  // guardar un canal que parte la poblacion de emparejamiento se rechaza
  // AQUI, igual que en la consola de operacion y en `validate.mjs` (que el
  // CI corre DESPUES del push a `main`, cuando las releases que leen
  // jsDelivr ya lo tienen). Para cambiar una clave invariante en todos los
  // canales, hazlo a la vez desde el repo principal (un solo commit).
  if (hasSchema(gameId)) {
    const schema = JSON.parse(readFileSync(schemaPath(gameId), 'utf8'));
    const porCanal = { ...readOtherChannels(gameId, channel), [channel]: data };
    const inv = channelSplits(schema, porCanal);
    const errores = [
      ...inv.problems.map((message) => ({ path: '', message, params: {} })),
      ...inv.splits.map((split) => ({
        path: split.path,
        message:
          `${split.path} es INVARIANTE entre canales (comparten `
          + 'emparejamiento) y quedaria distinto: '
          + split.values.map((v) => `${v.channel}=${JSON.stringify(v.value)}`)
            .join(', ')
          + '. Cambiala en TODOS los canales a la vez, en un solo commit.',
        params: { channelInvariant: true },
      })),
      // Juego que comparte poblacion: una invariante SIN escribir en el canal
      // que se guarda (el boton «restablecer»): una build ya instalada
      // aplicaria el default de SU release (GUA-2-1).
      ...unwrittenInvariants(schema, porCanal)
        .filter((u) => u.channels.includes(channel))
        .map((u) => ({
          path: u.path,
          message: `${u.path} es INVARIANTE entre canales: escribe su valor `
            + 'EXPLICITO (sin escribir, una build ya instalada usaria el '
            + 'default de SU release).',
          params: { channelInvariant: true, unwritten: true },
        })),
      // Clave que ELIGE BOLSA (todo juego multijugador): en el canal que se
      // guarda, escrita y con su default (ADR-109 § 0.4).
      ...poolKeyProblems(schema, porCanal).problems
        .filter((p) => p.channel === channel || p.kind === 'missing')
        .map((p) => ({
          path: p.kind === 'missing' ? '' : p.path,
          message: p.kind === 'off-default'
            ? `${p.path} elige la BOLSA de emparejamiento: aqui valdria `
              + `${JSON.stringify(p.value)} y su default es `
              + `${JSON.stringify(p.default)}; los dispositivos de este canal `
              + 'sin config crearian en otra bolsa.'
            : p.kind === 'unwritten'
              ? `${p.path} elige la BOLSA de emparejamiento: escribe su valor `
                + 'EXPLICITO.'
              : `${p.path}: la ruta no existe en el schema (regeneralo).`,
          params: { mpPoolKey: true, kind: p.kind },
        })),
    ];
    if (errores.length > 0) {
      return { ok: false, sinSchema: false, errors: errores };
    }
  }

  writeFileSync(
    channelPath(gameId, channel),
    `${JSON.stringify(data, null, 2)}\n`,
    'utf8',
  );
  return resultado;
}

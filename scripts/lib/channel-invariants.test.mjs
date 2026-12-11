import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  canonical,
  channelSplits,
  describeSplit,
  effectiveValueAt,
  poolKeyProblems,
  unwrittenInvariants,
} from './channel-invariants.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const SNAKE_SCHEMA = JSON.parse(
  readFileSync(join(ROOT, 'schemas', 'snake-classic.schema.json'), 'utf8'),
);
const channel = (name) => JSON.parse(
  readFileSync(join(ROOT, 'v1', 'games', 'snake-classic', `${name}.json`), 'utf8'),
);

// Schema minimo con la forma que emite el generador: objetos con
// `default: {}` (prefault) y la hoja con su default.
const MINI = {
  'x-channel-invariant': ['mp.authority.mode', 'mp.filter'],
  type: 'object',
  properties: {
    mp: {
      default: {},
      type: 'object',
      properties: {
        filter: { default: false, type: 'boolean', 'x-channel-invariant': true },
        authority: {
          default: {},
          type: 'object',
          properties: {
            mode: {
              default: 'local-host',
              enum: ['auto', 'local-host', 'cloud-server'],
              'x-channel-invariant': true,
            },
          },
        },
      },
    },
  },
};

test('ausente cuenta como el default del schema, en cualquier tramo', () => {
  assert.deepEqual(
    effectiveValueAt(MINI, { schemaVersion: 2 }, 'mp.authority.mode'),
    { found: true, value: 'local-host', written: false },
  );
  assert.deepEqual(
    effectiveValueAt(MINI, { mp: { authority: {} } }, 'mp.authority.mode'),
    { found: true, value: 'local-host', written: false },
  );
  assert.deepEqual(
    effectiveValueAt(MINI, { mp: { authority: { mode: 'auto' } } }, 'mp.authority.mode'),
    { found: true, value: 'auto', written: true },
  );
  assert.deepEqual(effectiveValueAt(MINI, {}, 'mp.nada'), { found: false });
});

test('EL CASO DEL INCIDENTE: prod sin escribir mode y beta en auto es ROJO', () => {
  // dic-2026: prod.json no fijaba `mp.authority.mode` (→ local-host, Photon)
  // y beta.json decia `auto` (→ la nube). Por BYTES no hay nada que comparar
  // en prod; por valor EFECTIVO son dos bolsas distintas.
  const res = channelSplits(MINI, {
    dev: { mp: { authority: { mode: 'auto' } } },
    beta: { mp: { authority: { mode: 'auto' } } },
    prod: { mp: { paywall: { enabled: false } } },
  });
  assert.equal(res.checked, 2);
  assert.deepEqual(res.problems, []);
  assert.equal(res.splits.length, 1);
  const [split] = res.splits;
  assert.equal(split.path, 'mp.authority.mode');
  const prod = split.values.find((v) => v.channel === 'prod');
  assert.deepEqual(prod, { channel: 'prod', value: 'local-host', written: false });
  const text = describeSplit('snake-classic', split);
  assert.match(text, /FAIL snake-classic: mp\.authority\.mode/);
  assert.match(text, /prod = "local-host" \(sin escribir/);
  assert.match(text, /beta = "auto"/);
});

test('escribir el default explicito o no escribirlo es lo mismo', () => {
  const res = channelSplits(MINI, {
    dev: { mp: { filter: false } },
    prod: {},
  });
  assert.equal(res.checked, 2);
  assert.deepEqual(res.splits, []);
});

test('una ruta declarada que el schema no tiene es un problema, nunca OK', () => {
  const roto = { ...MINI, 'x-channel-invariant': ['mp.authority.modo'] };
  const res = channelSplits(roto, { dev: {}, prod: {} });
  assert.equal(res.checked, 0);
  assert.equal(res.problems.length, 1);
  assert.match(res.problems[0], /mp\.authority\.modo/);
});

test('sin la marca en el schema no se declara nada, y una lista VACIA '
  + 'tampoco («0 claves iguales» no es un visto bueno; GUA-2-4)', () => {
  const { 'x-channel-invariant': _, ...sin } = MINI;
  assert.equal(channelSplits(sin, { dev: {} }).declared, null);
  assert.equal(
    channelSplits({ ...MINI, 'x-channel-invariant': [] }, { dev: {} }).declared,
    null,
  );
});

test('igualdad por valor: el orden de las claves no cuenta', () => {
  assert.equal(canonical({ a: 1, b: [1, { c: 2, d: 3 }] }),
    canonical({ b: [1, { d: 3, c: 2 }], a: 1 }));
});

test('schema REAL de snake: declara mode y filtro, y los canales de hoy cuadran', () => {
  assert.deepEqual(
    SNAKE_SCHEMA['x-channel-invariant'],
    ['mp.authority.mode', 'mp.deviceHostFilter'],
  );
  const res = channelSplits(SNAKE_SCHEMA, {
    dev: channel('dev'), beta: channel('beta'), prod: channel('prod'),
  });
  assert.equal(res.checked, 2);
  assert.deepEqual(res.problems, []);
  assert.deepEqual(res.splits, []);
});

test('schema REAL de snake + prod SIN escribir mode = ROJO (con el default '
  + 'nuevo `auto` ya no es un split por valor, pero una build instalada lo '
  + 'leeria con SU default: GUA-2-1)', () => {
  const prodAntes = structuredClone(channel('prod'));
  delete prodAntes.mp.authority.mode;
  const byChannel = {
    dev: channel('dev'), beta: channel('beta'), prod: prodAntes,
  };
  // Por valor efectivo los tres dicen `auto` (el default de ESTE schema)…
  assert.equal(channelSplits(SNAKE_SCHEMA, byChannel).splits.length, 0);
  // …pero prod no la escribe: rojo.
  assert.deepEqual(unwrittenInvariants(SNAKE_SCHEMA, byChannel), [
    { path: 'mp.authority.mode', channels: ['prod'] },
  ]);
  // Y con dev/beta en otro valor, ademas, el split del incidente.
  const conSplit = {
    ...byChannel,
    dev: { ...channel('dev'), mp: { ...channel('dev').mp, authority: { mode: 'local-host' } } },
    beta: { ...channel('beta'), mp: { ...channel('beta').mp, authority: { mode: 'local-host' } } },
  };
  const res = channelSplits(SNAKE_SCHEMA, conSplit);
  assert.equal(res.splits.length, 1);
  assert.equal(res.splits[0].path, 'mp.authority.mode');
  const prod = res.splits[0].values.find((v) => v.channel === 'prod');
  assert.equal(prod.value, 'auto');
  assert.equal(prod.written, false);
});

test('clave de BOLSA (x-mp-pool-key): canal a canal, escrita y con su '
  + 'default, tambien en un juego POR CANAL; en uno que comparte no repite '
  + 'lo que ya cubre la invariante', () => {
  const POOL = {
    type: 'object',
    'x-mp-pool-key': ['mp.authority.mode'],
    properties: {
      mp: {
        type: 'object',
        default: {},
        properties: {
          authority: {
            type: 'object',
            default: {},
            properties: {
              mode: { type: 'string', default: 'auto', 'x-mp-pool-key': true },
            },
          },
        },
      },
    },
  };
  const w = (mode) => ({ mp: { authority: mode === undefined ? {} : { mode } } });
  assert.deepEqual(
    poolKeyProblems(POOL, { dev: w('auto'), beta: w('auto'), prod: w('auto') }),
    { declared: ['mp.authority.mode'], checked: 1, covered: 0, problems: [] },
  );
  const bad = poolKeyProblems(POOL, {
    dev: w('auto'), beta: w('cloud-server'), prod: w(undefined),
  });
  assert.deepEqual(
    bad.problems.map((p) => [p.channel, p.kind]),
    [['beta', 'off-default'], ['prod', 'unwritten']],
  );
  // Sin la marca: nada que comprobar (dicho con `declared: null`).
  const { 'x-mp-pool-key': _, ...sin } = POOL;
  assert.equal(poolKeyProblems(sin, { dev: w('auto') }).declared, null);
  // Snake (comparte): su modo es invariante Y clave de bolsa; los rojos los
  // dan la invariante, la clave de bolsa no los repite.
  const snake = poolKeyProblems(SNAKE_SCHEMA, {
    dev: channel('dev'), beta: channel('beta'), prod: channel('prod'),
  });
  // La cubre la invariante: NO se cuenta como comprobada aquí, o la línea
  // OK de validate.mjs diría «escrita y con su default» de una clave que
  // no miró (GUA-3-7).
  assert.equal(snake.checked, 0);
  assert.equal(snake.covered, 1);
  assert.deepEqual(snake.problems, []);
});

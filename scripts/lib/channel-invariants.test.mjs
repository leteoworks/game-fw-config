import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  canonical,
  channelSplits,
  describeSplit,
  effectiveValueAt,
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

test('sin la marca en el schema no se declara nada (y se distingue de [])', () => {
  const { 'x-channel-invariant': _, ...sin } = MINI;
  assert.equal(channelSplits(sin, { dev: {} }).declared, null);
  assert.deepEqual(
    channelSplits({ ...MINI, 'x-channel-invariant': [] }, { dev: {} }).declared,
    [],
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

test('schema REAL de snake + el prod de ANTES del arreglo = ROJO', () => {
  const prodAntes = structuredClone(channel('prod'));
  delete prodAntes.mp.authority.mode;
  const res = channelSplits(SNAKE_SCHEMA, {
    dev: channel('dev'), beta: channel('beta'), prod: prodAntes,
  });
  assert.equal(res.splits.length, 1);
  assert.equal(res.splits[0].path, 'mp.authority.mode');
  const prod = res.splits[0].values.find((v) => v.channel === 'prod');
  assert.equal(prod.value, 'local-host');
  assert.equal(prod.written, false);
});

// Partilhas Fast · aderir a grupos e horários: as regras.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLoader } from './support/load-ts.mjs';

const load = createLoader();
const d = load('src/lib/fb-discovery.ts');

test('palavras-chave: separadas por vírgulas ou linhas, sem repetidas nem vazias', () => {
  assert.deepEqual(d.cleanKeywords('carros, Automóveis\nautomoveis ; x ,  viaturas usadas '), ['carros', 'Automóveis', 'viaturas usadas']);
  assert.deepEqual(d.cleanKeywords(''), []);
  assert.equal(d.cleanKeywords(Array.from({ length: 40 }, (_, i) => `palavra ${i}`)).length, 30);
});

test('adesões: o recomendado por dia e os grupos que não se voltam a tentar', () => {
  assert.equal(d.JOIN_RECOMMENDED_PER_DAY, 5);
  assert.deepEqual([...d.JOIN_DONE].sort(), ['joined', 'member', 'questions', 'requested']);
  for (const s of ['joined', 'requested', 'questions', 'member', 'limited', 'failed']) assert.ok(d.JOIN_STATUS_LABEL[s]);
});

test('horários: descrição em português', () => {
  assert.equal(d.describeSchedule([1, 2, 3, 4, 5], '18:00'), 'Dias úteis às 18:00');
  assert.equal(d.describeSchedule([0, 1, 2, 3, 4, 5, 6], '21:00'), 'Todos os dias às 21:00');
  assert.equal(d.describeSchedule([0, 3, 6], '09:30'), 'Qua, Sáb, Dom às 09:30');
  assert.equal(d.isValidTime('24:00'), false);
  assert.equal(d.isValidTime('07:05'), true);
});

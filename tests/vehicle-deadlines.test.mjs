// Regras das datas do IUC e da inspeção (src/lib/vehicle-deadlines.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
const { outputText } = ts.transpileModule(readFileSync('src/lib/vehicle-deadlines.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const mod = { exports: {} }; new Function('module', 'exports', outputText)(mod, mod.exports);
const d = mod.exports;

test('em 2026 o IUC é o último dia do mês da inspeção; desde 2027 é a data fixa da lei', () => {
  assert.equal(d.suggestIuc('2026-12-11', '2026-12-20'), '2026-12-31');
  assert.equal(d.suggestIuc('2026-12-11', '2027-04-20'), '2027-10-31');
  assert.equal(d.suggestIuc('2026-12-11', '2027-04-20', 7), '2027-07-31');
  assert.equal(d.suggestIuc('2026-12-11', ''), '2027-10-31', 'uma mota sem inspeção também tem prazo');
  assert.equal(d.suggestIuc('2026-12-11', '2026-03-10'), '2027-10-31', 'um mês que já passou não volta');
  assert.equal(d.suggestIuc('2027-10-31', null), '2027-10-31', 'no último dia ainda é este');
  assert.equal(d.suggestIuc('2027-11-01', null), '2028-04-30');
  assert.equal(d.suggestIuc('2028-04-30', '2028-09-01'), '2028-04-30');
  assert.equal(d.suggestIuc('2028-05-01', null), '2029-04-30');
});

test('pago: passa ao ano seguinte, e um segundo clique não salta outro ano', () => {
  assert.equal(d.nextIucAfter('2026-12-31'), '2027-10-31');
  assert.equal(d.nextIucAfter('2026-12-31', 7), '2027-07-31');
  assert.equal(d.nextIucAfter('2027-07-31', 7), '2028-04-30');
  assert.equal(d.nextIucAfter('2028-04-30'), '2029-04-30');
  assert.equal(d.nextIucAfter('2024-02-29'), '2025-02-28', 'um atraso antigo avança um ano de cada vez');
  assert.equal(d.canMarkIucPaid('2026-12-31', '2026-12-11'), true);
  assert.equal(d.canMarkIucPaid('2025-03-31', '2026-12-11'), true);
  assert.equal(d.canMarkIucPaid('2027-10-31', '2026-12-11'), false);
  assert.equal(d.canMarkIucPaid(null, '2026-12-11'), false);
});

test('datas impossíveis, anos bissextos e estado do prazo', () => {
  assert.equal(d.isIsoDay('2027-02-31'), false); assert.equal(d.isIsoDay('20/04/2027'), false); assert.equal(d.isIsoDay('2028-02-29'), true);
  assert.equal(d.suggestNextInspection('2028-02-29'), '2029-02-28');
  assert.equal(d.suggestNextInspection('2027-04-20'), '2028-04-20');
  assert.equal(d.deadlineState('2027-04-19', '2027-04-20'), 'late');
  assert.equal(d.deadlineState('2027-04-20', '2027-04-20'), 'soon', 'no próprio dia ainda não está em atraso');
  assert.equal(d.deadlineState('2027-05-04', '2027-04-20'), 'soon');
  assert.equal(d.deadlineState('2027-05-05', '2027-04-20'), 'ok');
  assert.equal(d.deadlineState('2027-04-30', '2027-04-01'), 'soon');
  assert.equal(d.deadlineState('', '2027-04-20'), null);
  assert.equal(d.todayLisbon(new Date('2027-06-30T23:30:00Z')), '2027-07-01');
});

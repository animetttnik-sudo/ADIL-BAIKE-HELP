// «Импорт фото»: слова Google Vision с рамками → строки отчёта по высоте → тот же разбор, что у PDF.
// Раскладка — как на реальном чеке 18.12 (tests/fixtures/receipt-2026-12-18.txt): названия слева,
// пустота, количества в правой колонке.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { rowsFromWords, visionRequest, wordsFromVision } from '../src/lib/ocrRows.js';
import { buildImport } from '../src/lib/salesImport.js';

const RECEIPT = readFileSync(new URL('./fixtures/receipt-2026-12-18.txt', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((l) => l.split('|'));

// детерминированный «шум» вместо Math.random
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;

/** Чек → слова Vision: моноширинный шрифт, число в колонке x=530, наклон angle (рад), шум ±jitter px. */
function fakeVision(lines, { angle = 0, jitter = 0, cx = 360, cy = 640 } = {}) {
  const CH = 9.6;
  const H = 12;
  const words = [];
  const rot = (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return {
      x: Math.round(cx + dx * Math.cos(angle) - dy * Math.sin(angle) + rnd() * jitter),
      y: Math.round(cy + dx * Math.sin(angle) + dy * Math.cos(angle) + rnd() * jitter),
    };
  };
  const box = (x, y, w) => [rot(x, y), rot(x + w, y), rot(x + w, y + H), rot(x, y + H)];
  lines.forEach(([name, qty], r) => {
    const y = 310 + r * 17.7;
    let x = 190;
    for (const word of name.split(' ')) {
      words.push({ description: word, boundingPoly: { vertices: box(x, y, word.length * CH) } });
      x += (word.length + 1) * CH;
    }
    if (qty) words.push({ description: qty, boundingPoly: { vertices: box(530 - qty.length * CH, y, qty.length * CH) } });
  });
  // Vision отдаёт слова не обязательно по строкам — перемешаем
  words.sort(() => rnd());
  return { responses: [{ textAnnotations: [{ description: 'весь текст' }, ...words] }] };
}

const expected = RECEIPT.map(([n, q]) => (q ? `${n} ${q}` : n));

test('ровное фото: каждая строка — название и своё количество', () => {
  assert.deepEqual(rowsFromWords(wordsFromVision(fakeVision(RECEIPT))), expected);
});

test('наклон 4° и шум ±3px: количество не уезжает на соседнюю строку', () => {
  assert.deepEqual(rowsFromWords(wordsFromVision(fakeVision(RECEIPT, { angle: (4 * Math.PI) / 180, jitter: 3 }))), expected);
  assert.deepEqual(rowsFromWords(wordsFromVision(fakeVision(RECEIPT, { angle: (-4 * Math.PI) / 180, jitter: 3 }))), expected);
});

test('фото вверх ногами — тот же порядок строк', () => {
  assert.deepEqual(rowsFromWords(wordsFromVision(fakeVision(RECEIPT, { angle: Math.PI }))), expected);
});

test('пропавшее слово ломает только свою строку, соседи на месте', () => {
  const v = fakeVision(RECEIPT);
  const ann = v.responses[0].textAnnotations;
  v.responses[0].textAnnotations = ann.filter((a) => a.description !== '34'); // «Чизбургер говядина 34»
  const rows = rowsFromWords(wordsFromVision(v));
  assert.ok(rows.includes('Чизбургер говядина'));
  assert.ok(rows.includes('Чизбургер курица 10'));
  assert.ok(rows.includes('Чесночный соус 1'));
});

test('Vision отделил запятую и точку: «0 , 5», «Мин . вода» склеиваются', () => {
  const W = (t, x, y) => ({ description: t, boundingPoly: { vertices: [{ x, y }, { x: x + 10 * t.length, y }, { x: x + 10 * t.length, y: y + 12 }, { x, y: y + 12 }] } });
  const v = { textAnnotations: [{}, W('Кола', 0, 0), W('0', 50, 0), W(',', 60, 0), W('5', 66, 0), W('1', 300, 0), W('Мин', 0, 20), W('.', 30, 20), W('вода', 36, 20), W('2', 300, 20)] };
  assert.deepEqual(rowsFromWords(wordsFromVision(v)), ['Кола 0,5 1', 'Мин. вода 2']);
});

test('строки с фото идут в разбор как из PDF', () => {
  const imp = buildImport(rowsFromWords(wordsFromVision(fakeVision(RECEIPT, { angle: 0.05, jitter: 2 }))));
  const q = Object.fromEntries([...imp.calc, ...imp.drinks, ...imp.sauces, ...imp.cups].map((x) => [x.calcId, x.qty]));
  assert.equal(q.fri, 11);
  assert.equal(q.crispy, 6);
  assert.equal(q.dr_cola1, 4);
  assert.equal(q.dr_fanta05, 3);
  assert.equal(q.cupsDisp, 6);
  assert.equal(q.sc_garlic, 1);
  // названия с настоящего чека (с «говядина», «Тэсти ролл …», «PRIME CHEESEBURGER»)
  assert.equal(q.bb, 3);
  assert.equal(q.bc, 1);
  assert.equal(q.prime, 1);
  assert.equal(q.bigG, 5);
  assert.equal(q.tg, 1);
  assert.equal(q.tk, 7);
  assert.equal(q.chili, 1);
  assert.equal(q.gp, 3);
  assert.equal(q.gs, 34);
  assert.equal(q.ks, 10);
  assert.equal(q.kpDv, 1);
  assert.equal(q.gsDv, 4);
  assert.equal(imp.drinks.find((x) => x.label === 'Бон аква 0,5')?.qty, 1); // «Мин.вода без газа 0,5»
  assert.deepEqual(imp.unknown, []);
});

test('ошибка Vision (неверный ключ) — понятное исключение; пустой ответ — пусто', () => {
  assert.throws(() => wordsFromVision({ responses: [{ error: { message: 'API key not valid' } }] }), /API key not valid/);
  assert.deepEqual(rowsFromWords(wordsFromVision({ responses: [{}] })), []);
  assert.equal(visionRequest('QUJD').requests[0].features[0].type, 'DOCUMENT_TEXT_DETECTION');
});

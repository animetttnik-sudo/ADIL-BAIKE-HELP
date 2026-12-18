/**
 * «Импорт фото» в «Расчёте кассы»: ответ Google Cloud Vision (слова с рамками) → строки отчёта
 * «название … количество», те же, что даёт PDF, — дальше их разбирает buildImport из salesImport.js.
 *
 * Чек напечатан в две колонки с пустотой посередине, поэтому строки собираются не по порядку слов,
 * а по высоте: название слева и число справа, стоящие на одном уровне, — одна строка.
 * Наклон фото снимается по среднему наклону слов. Чистые функции — тесты в tests/ocrRows.test.mjs.
 *
 * wordsFromVision(resp) → [{ text, box: [{x,y}×4] }]   (resp — ответ images:annotate целиком или responses[0])
 * rowsFromWords(words) → ['Best Burger говядина 3', …]  (сверху вниз)
 * visionRequest(base64) → тело запроса images:annotate
 */

export const VISION_URL = 'https://vision.googleapis.com/v1/images:annotate';

export const visionRequest = (base64) => ({
  requests: [
    {
      image: { content: base64 },
      features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
      imageContext: { languageHints: ['ru', 'en'] },
    },
  ],
});

/** Слова из ответа Vision (textAnnotations[0] — весь текст целиком, его пропускаем). */
export function wordsFromVision(resp) {
  const r = resp && Array.isArray(resp.responses) ? resp.responses[0] : resp;
  if (r && r.error) throw new Error(r.error.message || 'Ошибка Vision');
  const ann = (r && r.textAnnotations) || [];
  return ann
    .slice(1)
    .map((a) => ({
      text: String(a.description || '').trim(),
      box: ((a.boundingPoly && a.boundingPoly.vertices) || []).map((v) => ({ x: v.x || 0, y: v.y || 0 })),
    }))
    .filter((w) => w.text && w.box.length === 4);
}

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Наклон строки текста по словам (рамка Vision идёт по направлению чтения: v0→v1 — вдоль строки). */
function skewOf(words) {
  // по длинным словам: у коротких (цифра «3») рамка почти квадратная и угол шумный
  const long = words.filter((w) => w.text.length >= 3);
  const src = long.length >= 3 ? long : words;
  const angles = src.map(({ box: [a, b] }) => Math.atan2(b.y - a.y, b.x - a.x));
  // медиана через единичные векторы не нужна: углы одного фото лежат рядом (кроме ±π на перевёрнутом)
  const flip = angles.filter((t) => Math.abs(t) > Math.PI / 2).length > angles.length / 2;
  return median(angles.map((t) => (flip && t < 0 ? t + 2 * Math.PI : t)));
}

/**
 * Слова → строки «название … количество». Слова одной строки: центр по высоте (после поворота
 * на наклон) ближе половины высоты буквы к центру строки. Внутри строки — слева направо.
 */
export function rowsFromWords(words) {
  if (!words || !words.length) return [];
  const t = skewOf(words);
  const cos = Math.cos(-t);
  const sin = Math.sin(-t);
  const items = words.map((w) => {
    const cx = w.box.reduce((a, p) => a + p.x, 0) / 4;
    const cy = w.box.reduce((a, p) => a + p.y, 0) / 4;
    const [a, , , d] = w.box;
    return {
      text: w.text,
      x: cx * cos - cy * sin,
      y: cx * sin + cy * cos,
      h: Math.hypot(d.x - a.x, d.y - a.y),
    };
  });
  const h = median(items.map((i) => i.h)) || 1;
  items.sort((a, b) => a.y - b.y);
  const rows = [];
  for (const it of items) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(it.y - row.y) <= h * 0.5) {
      row.items.push(it);
      row.y = row.items.reduce((s, i) => s + i.y, 0) / row.items.length;
    } else rows.push({ y: it.y, items: [it] });
  }
  return rows.map((r) =>
    r.items
      .sort((a, b) => a.x - b.x)
      .map((i) => i.text)
      .join(' ')
      // Vision отделяет знаки: «0 , 5» → «0,5», «Мин . вода» → «Мин. вода»
      .replace(/(\d)\s*([.,])\s*(\d)/g, '$1$2$3')
      .replace(/\s+([.,:;])/g, '$1')
      .trim(),
  );
}

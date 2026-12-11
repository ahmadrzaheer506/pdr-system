const { PassThrough } = require('stream');
const PDFDocument = require('pdfkit');
const { drawPricedItems } = require('../services/pdf');

const LONG_EXTRA = 'Raise back gutter on main roof of this property and neighbours property, not including outrigger';

function openDoc() {
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  doc.pipe(new PassThrough());
  return doc;
}

describe('quote PDF priced extras (requirement 6.5)', () => {
  test('a short extra stays on one line', () => {
    const doc = openDoc();
    const start = 120;
    const y = drawPricedItems(doc, start, [{ description: 'Clear gutters', amount: 85 }]);
    expect(y).toBeGreaterThan(start);
    expect(y - start).toBeLessThan(30);
    doc.end();
  });

  test('a wrapping extra advances y by the full description height so the next heading cannot overlap', () => {
    const doc = openDoc();
    doc.font('Helvetica').fontSize(9);
    const wrapped = doc.heightOfString(LONG_EXTRA, { width: 366 });
    expect(wrapped).toBeGreaterThan(14);

    const start = 400;
    const afterExtras = drawPricedItems(doc, start, [{ description: LONG_EXTRA, amount: 250 }]);
    expect(afterExtras).toBeGreaterThanOrEqual(start + wrapped);
    expect(afterExtras - start).toBeGreaterThan(20);

    const shortDoc = openDoc();
    const afterShort = drawPricedItems(shortDoc, start, [{ description: 'Gutter', amount: 50 }]);
    expect(afterExtras).toBeGreaterThan(afterShort);
    shortDoc.end();
    doc.end();
  });

  test('several extras and an empty list both keep a stable cursor', () => {
    const doc = openDoc();
    expect(drawPricedItems(doc, 200, [])).toBe(204);
    const y = drawPricedItems(doc, 200, [
      { description: 'Extra A', amount: 10 },
      { description: LONG_EXTRA, amount: 20 },
      { description: 'Extra C', amount: 30 },
    ]);
    expect(y).toBeGreaterThan(200 + 14 * 3);
    doc.end();
  });

  test('wrapped extra lines indent after the bullet instead of lining up under it', () => {
    const doc = openDoc();
    const calls = [];
    const orig = doc.text.bind(doc);
    doc.text = (...args) => {
      calls.push({ str: args[0], x: args[1], opts: args[3] });
      return orig(...args);
    };
    drawPricedItems(doc, 100, [{ description: LONG_EXTRA, amount: 250 }]);
    expect(calls.find((c) => c.str === '•').x).toBe(52);
    const wording = calls.find((c) => String(c.str).includes('Raise back gutter'));
    expect(wording.x).toBe(64);
    expect(wording.opts).toMatchObject({ width: 366 });
    doc.end();
  });

  test('a wrapping extra near the page foot starts on the next page instead of drawing over the footer', () => {
    const doc = openDoc();
    const y = drawPricedItems(doc, 770, [{ description: LONG_EXTRA, amount: 250 }]);
    expect(y).toBeLessThan(120);
    doc.end();
  });
});

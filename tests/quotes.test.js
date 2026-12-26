const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const quotes = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'quotes.json'), 'utf8'));

test('quotes.json has distinct one-sentence losing and winning quotes', () => {
  for (const key of ['losing', 'winning']) {
    const list = quotes[key];
    assert.ok(Array.isArray(list), key + ' must be an array');
    assert.ok(list.length >= 5, key + ' should have several quotes');
    assert.equal(new Set(list).size, list.length, key + ' quotes must be unique');
    for (const q of list) {
      assert.equal(typeof q, 'string');
      assert.ok(q.trim().length > 20 && q.trim().length < 220, 'quote length: ' + q);
      assert.ok(q.trim().endsWith('.'), 'quote should end with a period: ' + q);
    }
  }
});

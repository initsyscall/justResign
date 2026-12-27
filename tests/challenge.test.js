const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../core.js');

test('math challenge uses two-digit operands and results for both operations', () => {
  const seenOps = new Set();
  for (let i = 0; i < 500; i++) {
    const p = Core.makeMathProblem();
    seenOps.add(p.op);
    assert.ok(Number.isInteger(p.a) && p.a >= 10 && p.a <= 99, 'a: ' + p.a);
    assert.ok(Number.isInteger(p.b) && p.b >= 10 && p.b <= 99, 'b: ' + p.b);
    assert.ok(p.answer >= 10 && p.answer <= 99, 'answer: ' + p.answer);
    assert.equal(p.question, p.a + ' ' + p.op + ' ' + p.b);
    assert.equal(p.answer, p.op === '+' ? p.a + p.b : p.a - p.b);
    assert.equal(Core.checkMathAnswer(String(p.answer), p.answer), true);
    assert.equal(Core.checkMathAnswer(' ' + p.answer + ' ', p.answer), true);
    assert.equal(Core.checkMathAnswer(String(p.answer + 1), p.answer), false);
    assert.equal(Core.checkMathAnswer('', p.answer), false);
    assert.equal(Core.checkMathAnswer('12.0', p.answer), false);
  }
  assert.deepEqual([...seenOps].sort(), ['+', '-']);

  const fixedRng = values => {
    let i = 0;
    return () => values[i++ % values.length];
  };
  const add = Core.makeMathProblem(fixedRng([0.1, 0.1, 0]));
  assert.deepEqual(add, { a: 18, b: 10, op: '+', question: '18 + 10', answer: 28 });
  const sub = Core.makeMathProblem(fixedRng([0.9, 0, 0]));
  assert.deepEqual(sub, { a: 20, b: 10, op: '-', question: '20 - 10', answer: 10 });
});

test('consciousness sentence selection and checking normalize whitespace and casing', () => {
  const sentence = Core.pickConsciousnessSentence(() => 0);
  assert.equal(
    sentence,
    'Im concious that i want to acess settings even tho im blocked im not changing setting just to give away free elo again.',
  );
  assert.equal(Core.pickConsciousnessSentence(() => 0.999), sentence);
  assert.equal(Core.checkSentence('  ' + sentence.toUpperCase() + '  ', sentence), true);
  assert.equal(Core.checkSentence(sentence.replace(/ /, '   '), sentence), true);
  assert.equal(Core.checkSentence(sentence.slice(0, -1), sentence), false);
  assert.equal(Core.checkSentence('', sentence), false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toDevanagari, isDevanagari, displayName, ensureHindiName } from '../src/lib/names.mjs';

const reply = (text) => async () => ({ output: { message: { content: [{ text }] } } });

test('Latin name -> Hindi via the model', async () => {
  assert.equal(await toDevanagari('Priyanshu', { send: reply('प्रियांशु') }), 'प्रियांशु');
});

test('already Hindi -> no model call', async () => {
  let called = false;
  assert.equal(await toDevanagari('रमेश', { send: async () => { called = true; } }), 'रमेश');
  assert.equal(called, false);
});

test('model answer that is not just a Devanagari name is rejected', async () => {
  assert.equal(await toDevanagari('Priyanshu', { send: reply('The name is प्रियांशु') }), null);
  assert.equal(await toDevanagari('Priyanshu', { send: async () => { throw new Error('throttled'); } }), null);
});

test('thinking tags are stripped', async () => {
  assert.equal(await toDevanagari('Ramesh', { send: reply('<thinking>x</thinking>रमेश') }), 'रमेश');
});

test('displayName prefers the Hindi name', () => {
  assert.equal(displayName({ name: 'Priyanshu', nameHi: 'प्रियांशु' }), 'प्रियांशु');
  assert.equal(displayName({ name: 'Priyanshu' }), 'Priyanshu');
  assert.equal(displayName(undefined), 'किसान');
  assert.ok(isDevanagari('ओम प्रकाश'));
});

test('ensureHindiName saves only when missing', async () => {
  const saved = [];
  const f = await ensureHindiName({ chatId: '1', name: 'रमेश' }, async (x) => saved.push(x));
  assert.equal(f.nameHi, 'रमेश'); assert.equal(saved.length, 1);
  await ensureHindiName(f, async (x) => saved.push(x));
  assert.equal(saved.length, 1);
});

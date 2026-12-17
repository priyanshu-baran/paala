import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  spokenTemp, spokenHour, spokenHighAlert, cleanForSpeech, alertAudioKey, numHi, adviceFor,
} from '../src/lib/messages.mjs';
import { stripThinking } from '../src/agent.mjs';

test('spoken temperatures use Hindi words', () => {
  assert.equal(spokenTemp(2.6), 'तीन डिग्री');
  assert.equal(spokenTemp(0.2), 'शून्य डिग्री');
  assert.equal(spokenTemp(-10.8), 'शून्य से ग्यारह डिग्री नीचे');
});

test('spoken hours', () => {
  assert.equal(spokenHour(3), 'रात तीन बजे');
  assert.equal(spokenHour(6), 'सुबह छह बजे');
  assert.equal(spokenHour(23), 'रात ग्यारह बजे');
});

test('spoken alert has no digits (so Polly never reads English numbers)', () => {
  const s = spokenHighAlert('nursery', { coldestHour: 5, minTemp: 1.4 });
  assert.doesNotMatch(s, /[0-9]/);
  assert.match(s, /ढक/);
});

test('audio cache key is shared by identical alerts', () => {
  assert.equal(alertAudioKey('potato', { coldestHour: 3, minTemp: 1.2 }), alertAudioKey('potato', { coldestHour: 3, minTemp: 0.6 }));
  assert.notEqual(alertAudioKey('potato', { coldestHour: 3, minTemp: 1 }), alertAudioKey('mustard', { coldestHour: 3, minTemp: 1 }));
});

test('cleanForSpeech strips emojis, markdown and °C', () => {
  assert.equal(cleanForSpeech('⚠️ **ठंड** 2°C 🌾'), 'ठंड 2 डिग्री');
});

test('numHi out of table falls back to digits', () => {
  assert.equal(numHi(55), '55');
});

test('advice only from the fixed table', () => {
  assert.equal(adviceFor('potato', 'LOW').length, 0);
  assert.equal(adviceFor('nursery', 'HIGH').length, 2);
});

test('stripThinking removes model reasoning', () => {
  assert.equal(stripThinking('<thinking>check tool</thinking>आज रात पाला पड़ेगा।'), 'आज रात पाला पड़ेगा।');
});

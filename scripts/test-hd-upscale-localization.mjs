import assert from 'node:assert/strict';
import { uiStringsFor, hasExactUiString, formatMessage, formatNumber } from '../lib/ui-strings.ts';

const locales = 'en ar ca cs da de el es-ES es-MX fi fr-FR fr-CA he hi hr hu id it ja ko ms nl no pl pt-BR pt-PT ro ru sk sv th tr uk vi zh-CN zh-TW'.split(' ');
const primary = uiStringsFor('en');
const keys = Object.keys(primary).filter(key => key.startsWith('hdUpscale') || key.startsWith('ux') || key.startsWith('pricing') || key.startsWith('contact'));
assert.equal(locales.length, 36);
assert.equal(keys.length, 49);
for (const locale of locales) {
  const strings = uiStringsFor(locale);
  for (const key of keys) {
    assert.equal(typeof strings[key], 'string', `${locale}:${key}`);
    assert.ok(strings[key].trim(), `${locale}:${key}`);
    assert.ok(!strings[key].includes('\uFFFD'), `${locale}:${key}`);
    assert.ok(hasExactUiString(locale, key), `${locale}:${key} must not use English fallback`);
  }
  assert.equal((strings.hdUpscaleCreditCost.match(/\{count\}/g) ?? []).length, 1, locale);
  assert.equal((strings.pricingStandardRemovals.match(/\{count\}/g) ?? []).length, 1, locale);
  assert.ok(strings.pricingCurrencyNote.includes('USD'), locale);
  assert.equal((strings.contactCaseSent.match(/\{reference\}/g) ?? []).length, 1, locale);
  const number = formatNumber(1, locale);
  assert.ok(formatMessage(strings.hdUpscaleCreditCost, { count: number }).includes(number), locale);
}
for (const [a, b] of [['es-ES', 'es-MX'], ['fr-FR', 'fr-CA'], ['pt-BR', 'pt-PT'], ['zh-CN', 'zh-TW']]) {
  assert.notDeepEqual(uiStringsFor(a), uiStringsFor(b), `${a}/${b} must keep region variants`);
}
console.log('PASS editor UX copy: 36 locales, 49 keys, credit placeholders, distinct locale variants');

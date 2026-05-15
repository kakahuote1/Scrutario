const {
  buildSearchPlan,
  normalizeText,
  textMatchesQuery
} = require('../src/main/text-index');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const sample = '大學之道，在明明德，在親民，在止於至善。女聞之而悅。';

assert(normalizeText('大學') === normalizeText('大学'), 'Traditional/simplified normalization failed.');
assert(normalizeText('說') === normalizeText('悦'), 'Tongjia normalization for 說/悦 failed.');
assert(textMatchesQuery(sample, '大学 明德'), 'AND query failed.');
assert(textMatchesQuery(sample, '小学|明德'), 'OR query failed.');
assert(!textMatchesQuery(sample, '明德 -親民'), 'Negative query failed.');
assert(textMatchesQuery(sample, '/明.德/'), 'Regex query failed.');
assert(textMatchesQuery(sample, '明~2德'), 'Proximity query failed.');
assert(buildSearchPlan('"大学之道"').groups[0].required[0] === '大学之道', 'Quoted phrase parse failed.');

console.log(JSON.stringify({ ok: true }));

// Practice lessons (agent-office/data/design/pelajaran-praktik.md, owner 30 Dec: "coding above all, creative thinking,
// math, accounting, graphic design, for every agent"). Measured on the real brain: multiple choice 12/12, real code 2/8:
// they KNOW, they cannot DO yet. So: tasks with a key the server works out itself, checked, corrected once, learnt.
//
// ---------------------------------------------------------------- the data contract
// Server -> runner (Negara, src/brains.ts): a code practice is a local job with one more field
//   job.check = { v: 1, mode: 'write'|'fix'|'change'|'two'|'create', fn: '<identifier>', tests: [{ a: [<args>], w: <expected> }] }
//   (JSON, at most 6 KB; tests empty for 'create'), handed ONLY to a runner whose pull says runner.practice >= 1
// Runner -> server (POST /api/worker/answer): answers[i].check =
//   { v: 1, ok: bool, error?: string(<=200), runs: [{ pass: n, total: n, results: [{ a, got, w, ok, err? }] (<= 6) }]
//     ('two': two runs, one per solution), codes: [string (<= 3000 chars)], create?: { examples: [{ a, r }], examplesOk,
//     distinct, depends } }   at most 8 KB of JSON; the answer text of a check job is kept up to 4,000 characters
// think(ctx, a, qid, { ..., check }) resolves with { text, engine, check } (check: the runner's object, untouched)
// The server never runs citizens' code: it only reads what the runner reports, and checks the shape and the numbers.
//
// Public (Frontend): /api/state.school.practice = { on, perMin, today: { asked, first, fixed, failed }, byKind:
//   { <subject>:<mode>: { asked, first, fixed, failed } }, levels: { code: [n1..n5], math, accounting, design },
//   creations: [{ id, name, problem, code, by: { id, name }, day }] (<= 20, newest first; text only), posters:
//   [{ id, by: { id, name }, day, title, bg, shapes: [...] }] (<= 12: numbers and plain text only), bench:
//   [{ day, code: { ok, n }, math, accounting, design }] }
// Per citizen (Negara: the profile): practiceOf(a) = { levels: { code, math, accounting, design }, done: { ... } }
//   shown next to the multiple-choice level as "can do" beside "knows".
import { cleanText, clamp, round } from './util.ts';
import { borderCheck } from './military.ts';
// (pelajaran-profesi, stage 1) lessons per trade: src/trades.ts; TRADES=off leaves every path below as it was
import { tradesOn, tradeView, tradeProfile, gradeTrade, tradeTaskFormat, tradeRightNote } from './trades.ts';
import type { State, Citizen } from './types.ts';

export const SUBJECTS = ['code', 'math', 'accounting', 'design'] as const;
export type Subject = typeof SUBJECTS[number];
export const FIELD_OF: Record<Subject, string> = { code: 'programming', math: 'math', accounting: 'accounting', design: 'art' };
export const practiceOn = () => String(process.env.PRACTICE ?? 'on').trim().toLowerCase() !== 'off';
// PRACTICE_PER_MIN=0 stops practice (not the default); unset, empty or not a number: 8
export const practicePerMin = () => { const v = String(process.env.PRACTICE_PER_MIN ?? '').trim(); const n = Number(v); return clamp(v !== '' && Number.isFinite(n) ? n : 8, 0, 120); };
export const CODE_MAX = 3000;

// ---------------------------------------------------------------- random helpers (a seed gives fixed tasks: the bench)
export type Rng = () => number;
export function seeded(seed: string): Rng {
  let h = 2166136261; for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; };
}
const ri = (r: Rng, a: number, b: number) => a + Math.floor(r() * (b - a + 1));
const pk = <T,>(r: Rng, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
const nums = (r: Rng, n: number, lo: number, hi: number) => Array.from({ length: n }, () => ri(r, lo, hi));
const words = ['apple', 'river', 'stone', 'cloud', 'lamp', 'bread', 'radio', 'tiger', 'olive', 'mango', 'pixel', 'robot', 'paper', 'ocean', 'cedar'];
const letters = 'abcdefghijklmnopqrstuvwxyz';

// ---------------------------------------------------------------- coding: 50 families, 10 a level, 2 a level for the exam only
// p(r): parameters; spec(p): what it must do; ref(p): the server's own reference (computes the expected results; never a
// citizen's code); tests(p, r): argument lists; src(p): a correct version as text (for 'fix' and 'change'); bug: the
// text change that breaks it; ch: a changed requirement (spec, ref, tests) for 'change'
export type CodeFam = { id: string; level: number; exam?: boolean; fn: string; sig: string; p: (r: Rng) => any; spec: (p: any) => string; ref: (p: any) => (...a: any[]) => any; tests: (p: any, r: Rng) => any[][];
  src?: (p: any) => string; bug?: [string, string]; ch?: { spec: (p: any) => string; ref: (p: any) => (...a: any[]) => any; tests?: (p: any, r: Rng) => any[][] } };
const none = () => ({});
const F = (x: CodeFam) => x;
export const CODE: CodeFam[] = [
  // level 1
  F({ id: 'c1_sum', level: 1, fn: 'sumList', sig: 'nums', p: none, spec: () => 'returns the sum of the numbers in the list (0 for an empty list)', ref: () => (a: number[]) => a.reduce((s, x) => s + x, 0),
    tests: (_, r) => [[nums(r, 5, -9, 30)], [[]], [nums(r, 8, 0, 99)], [[7]]], src: () => 'function sumList(nums) {\n  let t = 0;\n  for (let i = 0; i < nums.length; i++) t += nums[i];\n  return t;\n}', bug: ['i < nums.length', 'i < nums.length - 1'],
    ch: { spec: () => 'negative numbers must now be left out of the sum', ref: () => (a: number[]) => a.filter(x => x >= 0).reduce((s, x) => s + x, 0) } }),
  F({ id: 'c1_even', level: 1, fn: 'countEven', sig: 'nums', p: none, spec: () => 'returns how many numbers in the list are even', ref: () => (a: number[]) => a.filter(x => x % 2 === 0).length,
    tests: (_, r) => [[nums(r, 7, 0, 50)], [[]], [[1, 3, 5]], [nums(r, 10, -20, 20)]], src: () => 'function countEven(nums) {\n  let c = 0;\n  for (const n of nums) if (n % 2 === 0) c++;\n  return c;\n}', bug: ['n % 2 === 0', 'n % 2 === 1'],
    ch: { spec: () => 'it must now count the numbers divisible by 3 instead', ref: () => (a: number[]) => a.filter(x => x % 3 === 0).length } }),
  F({ id: 'c1_max', level: 1, fn: 'largest', sig: 'nums', p: none, spec: () => 'returns the largest number of a non-empty list', ref: () => (a: number[]) => Math.max(...a),
    tests: (_, r) => [[nums(r, 6, -50, 50)], [[-3, -8, -1]], [[4]], [nums(r, 9, 0, 999)]], src: () => 'function largest(nums) {\n  let m = nums[0];\n  for (const n of nums) if (n > m) m = n;\n  return m;\n}', bug: ['n > m', 'n < m'],
    ch: { spec: () => 'an empty list must now return null', ref: () => (a: number[]) => (a.length ? Math.max(...a) : null), tests: (_, r) => [[nums(r, 6, -50, 50)], [[]], [[4]], [[-3, -8, -1]]] } }),
  F({ id: 'c1_rev', level: 1, fn: 'reverseText', sig: 'text', p: none, spec: () => 'returns the text with its characters in reverse order', ref: () => (s: string) => s.split('').reverse().join(''),
    tests: (_, r) => [[pk(r, words)], [''], ['ab c'], [pk(r, words) + pk(r, words)]], src: () => "function reverseText(text) {\n  return text.split('').reverse().join('');\n}", bug: [".reverse()", ''],
    ch: { spec: () => 'the result must now also be in upper case', ref: () => (s: string) => s.split('').reverse().join('').toUpperCase() } }),
  F({ id: 'c1_rep', level: 1, fn: 'repeatWord', sig: 'word', p: r => ({ n: ri(r, 2, 5), sep: pk(r, ['-', ' ', ',']) }), spec: p => `returns the word repeated ${p.n} times, joined by "${p.sep}"`, ref: p => (w: string) => Array(p.n).fill(w).join(p.sep),
    tests: (_, r) => [[pk(r, words)], ['a'], [pk(r, words)]], src: p => `function repeatWord(word) {\n  return Array(${p.n}).fill(word).join('${p.sep}');\n}`, bug: ['fill(word)', "fill(word + ' ')"],
    ch: { spec: p => `the word must now be repeated ${p.n + 1} times`, ref: p => (w: string) => Array(p.n + 1).fill(w).join(p.sep) } }),
  F({ id: 'c1_temp', level: 1, fn: 'toFahrenheit', sig: 'celsius', p: none, spec: () => 'converts degrees Celsius to Fahrenheit (F = C x 9 / 5 + 32)', ref: () => (c: number) => c * 9 / 5 + 32,
    tests: (_, r) => [[ri(r, -4, 20) * 5], [0], [100], [-40]], src: () => 'function toFahrenheit(celsius) {\n  return celsius * 9 / 5 + 32;\n}', bug: ['+ 32', '- 32'],
    ch: { spec: () => 'the result must now be rounded to a whole number', ref: () => (c: number) => Math.round(c * 9 / 5 + 32), tests: (_, r) => [[ri(r, -30, 40)], [0], [37], [21]] } }),
  F({ id: 'c1_clamp', level: 1, fn: 'clampTo', sig: 'x', p: r => { const lo = ri(r, 0, 20); return { lo, hi: lo + ri(r, 10, 50) }; }, spec: p => `returns x limited to the range ${p.lo} to ${p.hi} (below: ${p.lo}, above: ${p.hi})`, ref: p => (x: number) => Math.min(p.hi, Math.max(p.lo, x)),
    tests: p => [[p.lo - 5], [p.hi + 7], [Math.floor((p.lo + p.hi) / 2)], [p.lo], [p.hi]], src: p => `function clampTo(x) {\n  if (x < ${p.lo}) return ${p.lo};\n  if (x > ${p.hi}) return ${p.hi};\n  return x;\n}`, bug: ['return x;', 'return x - 1;'] }),
  F({ id: 'c1_last', level: 1, fn: 'lastItem', sig: 'list', p: none, spec: () => 'returns the last item of the list, or null when it is empty', ref: () => (a: any[]) => (a.length ? a[a.length - 1] : null),
    tests: (_, r) => [[nums(r, 5, 0, 9)], [[]], [[pk(r, words)]], [[1, 'b', 3]]], src: () => 'function lastItem(list) {\n  return list.length ? list[list.length - 1] : null;\n}', bug: ['list.length - 1]', 'list.length]'],
    ch: { spec: () => 'it must now return the first item instead (still null when empty)', ref: () => (a: any[]) => (a.length ? a[0] : null) } }),
  F({ id: 'c1_char', level: 1, exam: true, fn: 'countLetter', sig: 'text', p: r => ({ ch: pk(r, 'aeiorst'.split('')) }), spec: p => `returns how many times the letter "${p.ch}" appears in the text, upper or lower case`, ref: p => (s: string) => s.toLowerCase().split('').filter(c => c === p.ch).length,
    tests: p => [[`${p.ch.toUpperCase()}x${p.ch}y${p.ch}`], ['zzz'], [''], [`${p.ch}${p.ch}${p.ch}`]] }),
  F({ id: 'c1_pal', level: 1, exam: true, fn: 'isPalindrome', sig: 'word', p: none, spec: () => 'returns true when the word reads the same backwards, ignoring upper and lower case', ref: () => (s: string) => { const w = s.toLowerCase(); return w === w.split('').reverse().join(''); },
    tests: () => [['Level'], ['abc'], ['a'], ['Noon'], ['abca']] }),
  // level 2
  F({ id: 'c2_avg', level: 2, fn: 'average', sig: 'nums', p: none, spec: () => 'returns the average of the numbers rounded to 2 decimals (Math.round(x * 100) / 100), and 0 for an empty list', ref: () => (a: number[]) => (a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length * 100) / 100 : 0),
    tests: (_, r) => [[nums(r, 5, 0, 100)], [[]], [[1, 2]], [nums(r, 7, -10, 10)]], src: () => 'function average(nums) {\n  if (!nums.length) return 0;\n  let s = 0;\n  for (const n of nums) s += n;\n  return Math.round(s / nums.length * 100) / 100;\n}', bug: ['s / nums.length', 's / (nums.length + 1)'],
    ch: { spec: () => 'the result must now be rounded to a whole number', ref: () => (a: number[]) => (a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length) : 0) } }),
  F({ id: 'c2_uniq', level: 2, fn: 'unique', sig: 'list', p: none, spec: () => 'returns the list without repeated values, keeping the first of each in order', ref: () => (a: any[]) => a.filter((x, i) => a.indexOf(x) === i),
    tests: (_, r) => [[nums(r, 10, 1, 5)], [[]], [['a', 'b', 'a']], [[3, 3, 3]]], src: () => 'function unique(list) {\n  return list.filter((x, i) => list.indexOf(x) === i);\n}', bug: ['=== i', '!== i'],
    ch: { spec: () => 'the result must now also be sorted from small to large (the lists hold numbers)', ref: () => (a: number[]) => a.filter((x, i) => a.indexOf(x) === i).sort((p, q) => p - q), tests: (_, r) => [[nums(r, 10, 1, 9)], [[]], [[5, 1, 5, 2]]] } }),
  F({ id: 'c2_cap', level: 2, fn: 'capitalizeWords', sig: 'text', p: none, spec: () => 'returns the text with the first letter of every word in upper case (words are separated by single spaces)', ref: () => (s: string) => s.split(' ').map(w => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' '),
    tests: (_, r) => [[`${pk(r, words)} ${pk(r, words)}`], [''], ['a'], ['hello big world']], src: () => "function capitalizeWords(text) {\n  return text.split(' ').map(w => w ? w[0].toUpperCase() + w.slice(1) : w).join(' ');\n}", bug: ['w.slice(1)', 'w.slice(2)'],
    ch: { spec: () => 'the rest of each word must now be lower case', ref: () => (s: string) => s.split(' ').map(w => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w)).join(' '), tests: () => [['hELLO wORLD'], [''], ['aBc']] } }),
  F({ id: 'c2_fizz', level: 2, fn: 'fizzWord', sig: 'n', p: r => { const a = pk(r, [2, 3, 4]); return { a, b: pk(r, [5, 7].filter(x => x % a)) }; }, spec: p => `returns "Fizz" when n is divisible by ${p.a}, "Buzz" when divisible by ${p.b}, "FizzBuzz" when by both, otherwise n as text`,
    ref: p => (n: number) => (n % (p.a * p.b) === 0 ? 'FizzBuzz' : n % p.a === 0 ? 'Fizz' : n % p.b === 0 ? 'Buzz' : String(n)),
    tests: p => [[p.a], [p.b], [p.a * p.b], [1], [p.a * p.b * 2 + 1]], src: p => `function fizzWord(n) {\n  if (n % ${p.a * p.b} === 0) return 'FizzBuzz';\n  if (n % ${p.a} === 0) return 'Fizz';\n  if (n % ${p.b} === 0) return 'Buzz';\n  return String(n);\n}`, bug: ["return String(n);", "return n;"] }),
  F({ id: 'c2_vow', level: 2, fn: 'countVowels', sig: 'text', p: none, spec: () => 'returns how many vowels (a, e, i, o, u, upper or lower case) are in the text', ref: () => (s: string) => s.toLowerCase().split('').filter(c => 'aeiou'.includes(c)).length,
    tests: () => [['Umbrella'], [''], ['rhythm'], ['AEIOU aeiou']], src: () => "function countVowels(text) {\n  let c = 0;\n  for (const ch of text.toLowerCase()) if ('aeiou'.includes(ch)) c++;\n  return c;\n}", bug: ["'aeiou'", "'aeio'"] }),
  F({ id: 'c2_dig', level: 2, fn: 'digitSum', sig: 'n', p: none, spec: () => 'returns the sum of the digits of a whole number 0 or more', ref: () => (n: number) => String(n).split('').reduce((s, d) => s + Number(d), 0),
    tests: (_, r) => [[ri(r, 100, 99999)], [0], [9], [1001]], src: () => 'function digitSum(n) {\n  let s = 0;\n  while (n > 0) {\n    s += n % 10;\n    n = Math.floor(n / 10);\n  }\n  return s;\n}', bug: ['s += n % 10;', 's += n % 9;'] }),
  F({ id: 'c2_minmax', level: 2, fn: 'minMax', sig: 'nums', p: none, spec: () => 'returns [smallest, largest] of a non-empty list', ref: () => (a: number[]) => [Math.min(...a), Math.max(...a)],
    tests: (_, r) => [[nums(r, 6, -20, 20)], [[5]], [nums(r, 9, 0, 300)]], src: () => 'function minMax(nums) {\n  let lo = nums[0], hi = nums[0];\n  for (const n of nums) {\n    if (n < lo) lo = n;\n    if (n > hi) hi = n;\n  }\n  return [lo, hi];\n}', bug: ['return [lo, hi];', 'return [hi, lo];'],
    ch: { spec: () => 'it must now return [smallest, largest, largest - smallest]', ref: () => (a: number[]) => [Math.min(...a), Math.max(...a), Math.max(...a) - Math.min(...a)] } }),
  F({ id: 'c2_above', level: 2, fn: 'above', sig: 'nums', p: r => ({ k: ri(r, 5, 50) }), spec: p => `returns the numbers greater than ${p.k}, in their order`, ref: p => (a: number[]) => a.filter(x => x > p.k),
    tests: (p, r) => [[[...nums(r, 6, 0, 99), p.k]], [[]], [[p.k, p.k + 1, p.k - 1]]], src: p => `function above(nums) {\n  return nums.filter(x => x > ${p.k});\n}`, bug: ['x > ', 'x >= '],
    ch: { spec: p => `numbers equal to ${p.k} must now be kept too`, ref: p => (a: number[]) => a.filter(x => x >= p.k) } }),
  F({ id: 'c2_words', level: 2, exam: true, fn: 'wordCount', sig: 'text', p: none, spec: () => 'returns the number of words; words are separated by one or more spaces; an empty or blank text has 0', ref: () => (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0),
    tests: () => [['one two  three'], [''], ['   '], [' lead and trail ']] }),
  F({ id: 'c2_fact', level: 2, exam: true, fn: 'factorial', sig: 'n', p: none, spec: () => 'returns n! (1 x 2 x ... x n) for n from 0 to 12 (0! is 1)', ref: () => (n: number) => { let f = 1; for (let i = 2; i <= n; i++) f *= i; return f; },
    tests: (_, r) => [[0], [1], [5], [ri(r, 6, 12)]] }),
  // level 3
  F({ id: 'c3_fib', level: 3, fn: 'fib', sig: 'n', p: none, spec: () => 'returns the n-th Fibonacci number: fib(0) = 0, fib(1) = 1, fib(n) = fib(n-1) + fib(n-2), for n up to 70', ref: () => (n: number) => { let a = 0, b = 1; for (let i = 0; i < n; i++) [a, b] = [b, a + b]; return a; },
    tests: (_, r) => [[0], [1], [10], [ri(r, 30, 70)]], src: () => 'function fib(n) {\n  let a = 0, b = 1;\n  for (let i = 0; i < n; i++) [a, b] = [b, a + b];\n  return a;\n}', bug: ['let a = 0, b = 1;', 'let a = 1, b = 1;'] }),
  F({ id: 'c3_prime', level: 3, fn: 'isPrime', sig: 'n', p: none, spec: () => 'returns true when n (a whole number) is a prime number', ref: () => (n: number) => { if (n < 2) return false; for (let i = 2; i * i <= n; i++) if (n % i === 0) return false; return true; },
    tests: (_, r) => [[1], [2], [25], [49], [97], [ri(r, 100, 500)]], src: () => 'function isPrime(n) {\n  if (n < 2) return false;\n  for (let i = 2; i * i <= n; i++) if (n % i === 0) return false;\n  return true;\n}', bug: ['i * i <= n', 'i * i < n'],
    ch: { spec: () => 'it must now return the smallest divisor above 1 instead (n itself for a prime, null below 2)', ref: () => (n: number) => { if (n < 2) return null; for (let i = 2; i * i <= n; i++) if (n % i === 0) return i; return n; } } }),
  F({ id: 'c3_gcd', level: 3, fn: 'gcd', sig: 'a, b', p: none, spec: () => 'returns the greatest common divisor of two whole numbers above 0', ref: () => (a: number, b: number) => { while (b) [a, b] = [b, a % b]; return a; },
    tests: (_, r) => [[12, 18], [7, 13], [ri(r, 2, 20) * 6, ri(r, 2, 20) * 4], [100, 10]], src: () => 'function gcd(a, b) {\n  while (b) [a, b] = [b, a % b];\n  return a;\n}', bug: ['return a;', 'return b;'],
    ch: { spec: () => 'it must now return the least common multiple instead', ref: () => (a: number, b: number) => { let x = a, y = b; while (y) [x, y] = [y, x % y]; return a / x * b; } } }),
  F({ id: 'c3_mode', level: 3, fn: 'mostCommon', sig: 'list', p: none, spec: () => 'returns the value that appears most often in a non-empty list; on a tie, the one that appears first', ref: () => (a: any[]) => { const c = new Map(); let best = a[0], n = 0; for (const x of a) { const k = (c.get(x) || 0) + 1; c.set(x, k); if (k > n) { n = k; best = x; } } return a.find(x => c.get(x) === n); },
    tests: (_, r) => [[nums(r, 9, 1, 4)], [[3, 1, 1, 3]], [['x']], [['b', 'a', 'a', 'b', 'c']]] }),
  F({ id: 'c3_flat', level: 3, fn: 'flattenOnce', sig: 'list', p: none, spec: () => 'returns the list with its inner lists opened one level ([1, [2, 3], [[4]]] gives [1, 2, 3, [4]])', ref: () => (a: any[]) => a.reduce((o: any[], x) => (Array.isArray(x) ? [...o, ...x] : [...o, x]), []),
    tests: () => [[[1, [2, 3], [[4]]]], [[]], [[[1], [2], 3]], [['a', ['b', ['c']]]]], src: () => 'function flattenOnce(list) {\n  const out = [];\n  for (const x of list) {\n    if (Array.isArray(x)) out.push(...x);\n    else out.push(x);\n  }\n  return out;\n}', bug: ['out.push(...x)', 'out.push(x)'] }),
  F({ id: 'c3_chunk', level: 3, fn: 'chunks', sig: 'list', p: r => ({ size: ri(r, 2, 4) }), spec: p => `returns the list cut into groups of ${p.size} (the last group may be smaller)`, ref: p => (a: any[]) => { const o = []; for (let i = 0; i < a.length; i += p.size) o.push(a.slice(i, i + p.size)); return o; },
    tests: (_, r) => [[nums(r, 7, 0, 9)], [[]], [nums(r, 8, 0, 9)], [[1]]], src: p => `function chunks(list) {\n  const out = [];\n  for (let i = 0; i < list.length; i += ${p.size}) out.push(list.slice(i, i + ${p.size}));\n  return out;\n}`, bug: ['i += ', 'i += 1 + '],
    ch: { spec: p => `the groups must now hold ${p.size + 1} items each`, ref: p => (a: any[]) => { const o = []; for (let i = 0; i < a.length; i += p.size + 1) o.push(a.slice(i, i + p.size + 1)); return o; } } }),
  F({ id: 'c3_rot', level: 3, fn: 'rotateRight', sig: 'list', p: r => ({ k: ri(r, 1, 9) }), spec: p => `returns the list rotated ${p.k} places to the right ([1, 2, 3] rotated 1 gives [3, 1, 2]); ${p.k} may be larger than the length`, ref: p => (a: any[]) => { if (!a.length) return []; const k = p.k % a.length; return [...a.slice(a.length - k), ...a.slice(0, a.length - k)]; },
    tests: (_, r) => [[nums(r, 5, 0, 9)], [[]], [[1, 2]], [nums(r, 11, 0, 9)]], src: p => `function rotateRight(list) {\n  if (!list.length) return [];\n  const k = ${p.k} % list.length;\n  return [...list.slice(list.length - k), ...list.slice(0, list.length - k)];\n}`, bug: [` % list.length`, ''] }),
  F({ id: 'c3_rle', level: 3, fn: 'runLength', sig: 'text', p: none, spec: () => 'returns each run of the same letter as the letter and its count ("aaab" gives "a3b1", "" gives "")', ref: () => (s: string) => { let o = '', i = 0; while (i < s.length) { let j = i; while (j < s.length && s[j] === s[i]) j++; o += s[i] + (j - i); i = j; } return o; },
    tests: () => [['aaab'], [''], ['abc'], ['zzzzzzzzzzzz']], src: () => "function runLength(text) {\n  let out = '', i = 0;\n  while (i < text.length) {\n    let j = i;\n    while (j < text.length && text[j] === text[i]) j++;\n    out += text[i] + (j - i);\n    i = j;\n  }\n  return out;\n}", bug: ['(j - i)', '(j - i - 1)'] }),
  F({ id: 'c3_anag', level: 3, exam: true, fn: 'isAnagram', sig: 'a, b', p: none, spec: () => 'returns true when the two texts use the same letters the same number of times, ignoring case and spaces', ref: () => (a: string, b: string) => { const k = (s: string) => s.toLowerCase().replace(/ /g, '').split('').sort().join(''); return k(a) === k(b); },
    tests: () => [['Listen', 'Silent'], ['a b', 'ab'], ['abc', 'abd'], ['aab', 'abb']] }),
  F({ id: 'c3_second', level: 3, exam: true, fn: 'secondLargest', sig: 'nums', p: none, spec: () => 'returns the second largest DIFFERENT value of the list, or null when there is none', ref: () => (a: number[]) => { const u = [...new Set(a)].sort((p, q) => q - p); return u.length > 1 ? u[1] : null; },
    tests: (_, r) => [[nums(r, 7, 0, 30)], [[5, 5, 5]], [[1, 2]], [[9, 9, 3]]] }),
  // level 4
  F({ id: 'c4_bsearch', level: 4, fn: 'binarySearch', sig: 'sorted, x', p: none, spec: () => 'returns the index of x in a list sorted from small to large, or -1; it must look at no more than about log2(n) items (halve the range each step)', ref: () => (a: number[], x: number) => a.indexOf(x),
    tests: (_, r) => { const a = [...new Set(nums(r, 30, 0, 200))].sort((p, q) => p - q); return [[a, a[ri(r, 0, a.length - 1)]], [a, -5], [[], 1], [[4], 4]]; }, src: () => 'function binarySearch(sorted, x) {\n  let lo = 0, hi = sorted.length - 1;\n  while (lo <= hi) {\n    const mid = (lo + hi) >> 1;\n    if (sorted[mid] === x) return mid;\n    if (sorted[mid] < x) lo = mid + 1; else hi = mid - 1;\n  }\n  return -1;\n}', bug: ['return mid;', 'return mid + 1;'] }),
  F({ id: 'c4_merge', level: 4, fn: 'mergeSorted', sig: 'a, b', p: none, spec: () => 'merges two lists that are each sorted from small to large into one sorted list (without calling sort)', ref: () => (a: number[], b: number[]) => [...a, ...b].sort((p, q) => p - q),
    tests: (_, r) => [[nums(r, 5, 0, 50).sort((p, q) => p - q), nums(r, 6, 0, 50).sort((p, q) => p - q)], [[], [1, 2]], [[3], []], [[1, 1], [1]]], src: () => 'function mergeSorted(a, b) {\n  const out = []; let i = 0, j = 0;\n  while (i < a.length && j < b.length) out.push(a[i] <= b[j] ? a[i++] : b[j++]);\n  while (i < a.length) out.push(a[i++]);\n  while (j < b.length) out.push(b[j++]);\n  return out;\n}', bug: ['  while (j < b.length) out.push(b[j++]);\n', ''] }),
  F({ id: 'c4_roman', level: 4, fn: 'romanToNumber', sig: 'text', p: none, spec: () => 'returns the value of a Roman numeral (I V X L C D M; a smaller symbol before a larger one is subtracted: IV = 4, XC = 90)', ref: () => (s: string) => { const v: any = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }; let t = 0; for (let i = 0; i < s.length; i++) t += v[s[i]] < (v[s[i + 1]] || 0) ? -v[s[i]] : v[s[i]]; return t; },
    tests: () => [['III'], ['IV'], ['XCIX'], ['MCMXCIV'], ['LVIII']], src: () => "function romanToNumber(text) {\n  const v = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };\n  let t = 0;\n  for (let i = 0; i < text.length; i++) t += v[text[i]] < (v[text[i + 1]] || 0) ? -v[text[i]] : v[text[i]];\n  return t;\n}", bug: ['? -v[text[i]]', '? v[text[i]]'] }),
  F({ id: 'c4_toroman', level: 4, fn: 'toRoman', sig: 'n', p: none, spec: () => 'returns n (1 to 3999) as a Roman numeral (4 = IV, 9 = IX, 40 = XL, 90 = XC, 400 = CD, 900 = CM)', ref: () => (n: number) => { const t: [number, string][] = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]; let o = ''; for (const [v, s] of t) while (n >= v) { o += s; n -= v; } return o; },
    tests: (_, r) => [[4], [9], [1994], [ri(r, 1, 3999)], [3888]] }),
  F({ id: 'c4_brackets', level: 4, fn: 'balanced', sig: 'text', p: none, spec: () => 'returns true when every bracket ( [ { in the text is closed by its own kind in the right order', ref: () => (s: string) => { const st: string[] = [], m: any = { ')': '(', ']': '[', '}': '{' }; for (const c of s) { if ('([{'.includes(c)) st.push(c); else if (m[c]) { if (st.pop() !== m[c]) return false; } } return st.length === 0; },
    tests: () => [['([]{})'], ['(]'], ['(('], ['a(b)c'], ['']], src: () => "function balanced(text) {\n  const st = [], m = { ')': '(', ']': '[', '}': '{' };\n  for (const c of text) {\n    if ('([{'.includes(c)) st.push(c);\n    else if (m[c] && st.pop() !== m[c]) return false;\n  }\n  return st.length === 0;\n}", bug: ['return st.length === 0;', 'return true;'] }),
  F({ id: 'c4_transpose', level: 4, fn: 'transpose', sig: 'matrix', p: none, spec: () => 'returns the matrix (a list of rows of equal length) with rows and columns swapped', ref: () => (m: any[][]) => (m.length ? m[0].map((_, j) => m.map(row => row[j])) : []),
    tests: (_, r) => [[[[1, 2, 3], [4, 5, 6]]], [[]], [[[7]]], [[nums(r, 2, 0, 9), nums(r, 2, 0, 9), nums(r, 2, 0, 9)]]], src: () => 'function transpose(matrix) {\n  if (!matrix.length) return [];\n  return matrix[0].map((_, j) => matrix.map(row => row[j]));\n}', bug: ['row => row[j]', 'row => row[0]'] }),
  F({ id: 'c4_pascal', level: 4, fn: 'pascalRow', sig: 'n', p: none, spec: () => 'returns row n of Pascal\'s triangle (row 0 is [1], row 1 is [1, 1], row 2 is [1, 2, 1])', ref: () => (n: number) => { let row = [1]; for (let i = 0; i < n; i++) row = [1, ...row.slice(1).map((x, k) => x + row[k]), 1]; return row; },
    tests: (_, r) => [[0], [1], [4], [ri(r, 6, 15)]] }),
  F({ id: 'c4_topword', level: 4, fn: 'topWord', sig: 'text', p: none, spec: () => 'returns the word used most often (in lower case; words are letters only, anything else separates them); on a tie, the alphabetically first', ref: () => (s: string) => { const c = new Map<string, number>(); for (const w of s.toLowerCase().split(/[^a-z]+/).filter(Boolean)) c.set(w, (c.get(w) || 0) + 1); return [...c].sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1))[0]?.[0] ?? null; },
    tests: () => [['The cat and the hat. THE end'], ['b a b a'], ['one'], ['Go, go, GO! stop']] }),
  F({ id: 'c4_caesar', level: 4, exam: true, fn: 'shiftLetters', sig: 'text', p: r => ({ k: ri(r, 1, 25) }), spec: p => `shifts every letter ${p.k} places forward in the alphabet, wrapping z to a, keeping upper and lower case; other characters stay`, ref: p => (s: string) => s.replace(/[a-z]/gi, c => { const b = c <= 'Z' ? 65 : 97; return String.fromCharCode((c.charCodeAt(0) - b + p.k) % 26 + b); }),
    tests: () => [['abc xyz'], ['Hello, World!'], [''], ['ZzAa']] }),
  F({ id: 'c4_group', level: 4, exam: true, fn: 'groupByLength', sig: 'words', p: none, spec: () => 'returns an object whose keys are word lengths and whose values are the words of that length, in their order', ref: () => (ws: string[]) => { const o: any = {}; for (const w of ws) (o[w.length] ||= []).push(w); return o; },
    tests: (_, r) => [[[pk(r, words), pk(r, words), 'a', 'bb', 'cc']], [[]], [['x', 'y']]] }),
  // level 5
  F({ id: 'c5_ranges', level: 5, fn: 'ranges', sig: 'nums', p: none, spec: () => 'takes whole numbers sorted from small to large without repeats and returns them as ranges: [1, 2, 3, 5, 7, 8] gives "1-3,5,7-8"', ref: () => (a: number[]) => { const o: string[] = []; for (let i = 0; i < a.length;) { let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++; o.push(j > i ? `${a[i]}-${a[j]}` : `${a[i]}`); i = j + 1; } return o.join(','); },
    tests: () => [[[1, 2, 3, 5, 7, 8]], [[]], [[4]], [[1, 3, 5]], [[-2, -1, 0, 2]]] }),
  F({ id: 'c5_primes', level: 5, fn: 'countPrimes', sig: 'n', p: none, spec: () => 'returns how many prime numbers are smaller than n, for n up to 200000, fast (under a tenth of a second)', ref: () => (n: number) => { if (n < 3) return 0; const s = new Uint8Array(n); let c = 0; for (let i = 2; i < n; i++) { if (!s[i]) { c++; for (let j = i * i; j < n; j += i) s[j] = 1; } } return c; },
    tests: (_, r) => [[10], [2], [100], [ri(r, 100000, 200000)]] }),
  F({ id: 'c5_coins', level: 5, fn: 'minCoins', sig: 'amount', p: r => ({ coins: pk(r, [[1, 3, 4], [1, 5, 6, 9], [2, 7, 10]]) }), spec: p => `returns the fewest coins of the values ${p.coins.join(', ')} (as many of each as needed) that add up to amount exactly, or -1 if it cannot be done (amount up to 500)`,
    ref: p => (n: number) => { const d = Array(n + 1).fill(Infinity); d[0] = 0; for (let i = 1; i <= n; i++) for (const c of p.coins) if (c <= i && d[i - c] + 1 < d[i]) d[i] = d[i - c] + 1; return d[n] === Infinity ? -1 : d[n]; },
    tests: (_, r) => [[6], [0], [ri(r, 20, 500)], [11], [1]] }),
  F({ id: 'c5_run', level: 5, fn: 'longestRise', sig: 'nums', p: none, spec: () => 'returns the length of the longest run of neighbouring numbers that keep strictly rising (0 for an empty list)', ref: () => (a: number[]) => { let best = a.length ? 1 : 0, cur = 1; for (let i = 1; i < a.length; i++) { cur = a[i] > a[i - 1] ? cur + 1 : 1; best = Math.max(best, cur); } return best; },
    tests: (_, r) => [[[1, 2, 2, 3, 4, 5, 1]], [[]], [[5, 4, 3]], [nums(r, 12, 0, 9)]], src: () => 'function longestRise(nums) {\n  let best = nums.length ? 1 : 0, cur = 1;\n  for (let i = 1; i < nums.length; i++) {\n    cur = nums[i] > nums[i - 1] ? cur + 1 : 1;\n    best = Math.max(best, cur);\n  }\n  return best;\n}', bug: [': 1;', ': 0;'] }),
  F({ id: 'c5_spiral', level: 5, fn: 'spiral', sig: 'matrix', p: none, spec: () => 'returns the items of the matrix in clockwise spiral order, starting top left', ref: () => (m: any[][]) => { const o: any[] = []; let t = 0, b = m.length - 1, l = 0, rr = (m[0]?.length ?? 0) - 1; while (t <= b && l <= rr) { for (let j = l; j <= rr; j++) o.push(m[t][j]); t++; for (let i = t; i <= b; i++) o.push(m[i][rr]); rr--; if (t <= b) { for (let j = rr; j >= l; j--) o.push(m[b][j]); b--; } if (l <= rr) { for (let i = b; i >= t; i--) o.push(m[i][l]); l++; } } return o; },
    tests: () => [[[[1, 2, 3], [4, 5, 6], [7, 8, 9]]], [[]], [[[1, 2], [3, 4], [5, 6]]], [[[1, 2, 3, 4]]]] }),
  F({ id: 'c5_rpn', level: 5, fn: 'evalRPN', sig: 'tokens', p: none, spec: () => 'evaluates a list of tokens in reverse Polish notation with + - * and / (division drops the fraction toward zero, Math.trunc)', ref: () => (t: string[]) => { const st: number[] = []; for (const x of t) { if ('+-*/'.includes(x) && x.length === 1) { const b = st.pop()!, a = st.pop()!; st.push(x === '+' ? a + b : x === '-' ? a - b : x === '*' ? a * b : Math.trunc(a / b)); } else st.push(Number(x)); } return st[0]; },
    tests: () => [[['2', '1', '+', '3', '*']], [['4', '13', '5', '/', '+']], [['10', '3', '-']], [['7', '-2', '/']]] }),
  F({ id: 'c5_edit', level: 5, fn: 'editDistance', sig: 'a, b', p: none, spec: () => 'returns the fewest single-letter inserts, deletes or replacements that turn text a into text b', ref: () => (a: string, b: string) => { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; },
    tests: () => [['kitten', 'sitting'], ['', 'abc'], ['same', 'same'], ['flaw', 'lawn']] }),
  F({ id: 'c5_ip', level: 5, fn: 'validIPv4', sig: 'text', p: none, spec: () => 'returns true for an IPv4 address: four numbers 0-255 separated by dots, digits only, no leading zeros (0 itself is fine)', ref: () => (s: string) => { const p = s.split('.'); return p.length === 4 && p.every(x => /^\d+$/.test(x) && (x === '0' || !x.startsWith('0')) && Number(x) <= 255); },
    tests: () => [['192.168.0.1'], ['256.1.1.1'], ['1.2.3'], ['01.2.3.4'], ['0.0.0.0'], ['1.2.3.a']] }),
  F({ id: 'c5_dur', level: 5, exam: true, fn: 'parseDuration', sig: 'text', p: none, spec: () => 'turns a duration like "1h30m15s" into seconds; each part (h, m, s) is optional but they come in that order', ref: () => (s: string) => { const m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/); return m ? Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : null; },
    tests: () => [['1h30m15s'], ['45m'], ['2h'], ['10s'], ['3h5s']] }),
  F({ id: 'c5_interval', level: 5, exam: true, fn: 'mergeIntervals', sig: 'list', p: none, spec: () => 'merges overlapping [start, end] intervals (touching ones too) and returns them sorted by start', ref: () => (a: number[][]) => { const s = [...a].sort((p, q) => p[0] - q[0]); const o: number[][] = []; for (const [x, y] of s) { const l = o[o.length - 1]; if (l && x <= l[1]) l[1] = Math.max(l[1], y); else o.push([x, y]); } return o; },
    tests: () => [[[[1, 3], [2, 6], [8, 10]]], [[]], [[[5, 6], [1, 2], [2, 4]]], [[[1, 10], [2, 3]]]] }),
];
const CODE_BY_ID = new Map(CODE.map(f => [f.id, f]));

// ---------------------------------------------------------------- math: 25 families (4 for the exam only), numbers only
export type NumFam = { id: string; level: number; exam?: boolean; make: (r: Rng) => { q: string; answer: number; tol?: number } };
const N = (id: string, level: number, make: NumFam['make'], exam = false): NumFam => ({ id, level, make, ...(exam ? { exam: true } : {}) });
export const MATH: NumFam[] = [
  N('m1_shop', 1, r => { const a = ri(r, 2, 9), pa = ri(r, 3, 20), b = ri(r, 1, 6), pb = ri(r, 5, 40); return { q: `You buy ${a} loaves at ${pa} CAI each and ${b} jars of honey at ${pb} CAI each. How much do you pay in all?`, answer: a * pa + b * pb }; }),
  N('m1_change', 1, r => { const p = ri(r, 12, 180), g = (Math.floor(p / 50) + 1) * 50 + pk(r, [0, 50]); return { q: `Lunch costs ${p} CAI and you pay with ${g} CAI. How much change do you get?`, answer: g - p }; }),
  N('m1_split', 1, r => { const n = ri(r, 3, 8), each = ri(r, 12, 60); return { q: `A dinner bill of ${n * each} CAI is shared equally by ${n} friends. How much does each pay?`, answer: each }; }),
  N('m2_disctax', 2, r => { const p = ri(r, 4, 40) * 10, d = pk(r, [10, 20, 25]), t = pk(r, [5, 10]); return { q: `A lamp costs ${p} CAI. It is ${d}% off, then ${t}% tax is added to the reduced price. What do you pay?`, answer: round(p * (1 - d / 100) * (1 + t / 100), 2), tol: 0.01 }; }),
  N('m2_trip', 2, r => { const d1 = ri(r, 2, 9) * 10, v1 = pk(r, [40, 60, 80]), d2 = ri(r, 2, 9) * 10, v2 = pk(r, [20, 30, 40]); return { q: `A bus drives ${d1} km at ${v1} km/h, then ${d2} km at ${v2} km/h. How many minutes does the trip take?`, answer: round(d1 / v1 * 60 + d2 / v2 * 60, 1), tol: 0.1 }; }),
  N('m2_newavg', 2, r => { const n = ri(r, 3, 6), a = ri(r, 50, 80), s = ri(r, 60, 100); return { q: `Your average over ${n} tests is ${a}. The next test scores ${s}. What is your new average? (round to 2 decimals)`, answer: round((n * a + s) / (n + 1), 2), tol: 0.01 }; }),
  N('m2_pct', 2, r => { const o = ri(r, 20, 80) * 10, c = pk(r, [10, 15, 20, 30, 40]); const nw = o * (1 + c / 100); return { q: `Rent went from ${o} to ${nw} CAI. By how many percent did it rise?`, answer: c, tol: 0.01 }; }),
  N('m3_compound', 3, r => { const p = ri(r, 10, 50) * 100, i = pk(r, [2, 3, 5, 8]), y = ri(r, 2, 4); return { q: `You save ${p} CAI at ${i}% interest a year, added to the savings each year. How much after ${y} years? (2 decimals)`, answer: round(p * (1 + i / 100) ** y, 2), tol: 0.02 }; }),
  N('m3_workers', 3, r => { const a = pk(r, [2, 3, 4, 6]), b = pk(r, [3, 4, 6, 12].filter(x => x !== a)); return { q: `Mira paints a fence in ${a} days, Teo in ${b} days. Working together, how many days do they need? (2 decimals)`, answer: round(a * b / (a + b), 2), tol: 0.01 }; }),
  N('m3_mix', 3, r => { const l1 = ri(r, 2, 8), c1 = pk(r, [10, 20, 30]), l2 = ri(r, 2, 8), c2 = pk(r, [40, 50, 60]); return { q: `You mix ${l1} litres of ${c1}% juice with ${l2} litres of ${c2}% juice. What percent juice is the mix? (2 decimals)`, answer: round((l1 * c1 + l2 * c2) / (l1 + l2), 2), tol: 0.01 }; }),
  N('m3_ratio', 3, r => { const a = ri(r, 1, 5), b = ri(r, 1, 5), c = ri(r, 1, 5), k = ri(r, 10, 60); return { q: `${(a + b + c) * k} CAI is shared between Ana, Bo and Cy in the ratio ${a}:${b}:${c}. How much does Cy get?`, answer: c * k }; }),
  N('m3_lshape', 3, r => { const w = ri(r, 6, 15), h = ri(r, 6, 15), cw = ri(r, 2, w - 3), ch = ri(r, 2, h - 3); return { q: `A floor is a ${w} m by ${h} m rectangle with a ${cw} m by ${ch} m corner cut out. What is its area in m²?`, answer: w * h - cw * ch }; }),
  N('m4_breakeven', 4, r => { const f = ri(r, 10, 60) * 100, p = ri(r, 12, 30), c = ri(r, 4, p - 4); return { q: `A stall pays ${f} CAI a month in fixed costs. Each item sells for ${p} and costs ${c} CAI to make. How many items must it sell to break even? (whole items)`, answer: Math.ceil(f / (p - c)) }; }),
  N('m4_loan', 4, r => { const l = ri(r, 10, 60) * 100, i = pk(r, [5, 10, 12]), m = pk(r, [6, 10, 12]); return { q: `A loan of ${l} CAI has ${i}% simple interest for the whole loan, paid back in ${m} equal monthly payments. What is each payment? (2 decimals)`, answer: round(l * (1 + i / 100) / m, 2), tol: 0.01 }; }),
  N('m4_dice', 4, r => { const k = ri(r, 3, 11); let n = 0; for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) if (a + b === k) n++; return { q: `Two fair dice are rolled. What is the chance their sum is ${k}? (as a decimal, 4 places)`, answer: round(n / 36, 4), tol: 0.0001 }; }),
  N('m4_arith', 4, r => { const a = ri(r, 1, 20), d = ri(r, 2, 9), n = ri(r, 10, 40); return { q: `A savings plan puts in ${a} CAI on day 1, then ${d} CAI more each day than the day before. How much is put in over ${n} days in all?`, answer: n * (2 * a + (n - 1) * d) / 2 }; }),
  N('m4_tank', 4, r => { const v = ri(r, 4, 20) * 50, i = ri(r, 30, 60), o = ri(r, 5, 25); return { q: `A ${v}-litre tank fills at ${i} litres a minute while it leaks ${o} litres a minute. Starting empty, how many minutes to fill it? (2 decimals)`, answer: round(v / (i - o), 2), tol: 0.01 }; }),
  N('m5_growth', 5, r => { const p = ri(r, 2, 9) * 100, d = pk(r, [2, 3, 5]), t = d * ri(r, 3, 6); return { q: `A colony of ${p} bacteria doubles every ${d} days. How many are there after ${t} days?`, answer: p * 2 ** (t / d) }; }),
  N('m5_fence', 5, r => { const f = ri(r, 10, 60) * 4; return { q: `You have ${f} m of fence for a rectangular garden. What is the largest area you can enclose, in m²?`, answer: (f / 4) ** 2 }; }),
  N('m5_weighted', 5, r => { const g = [ri(r, 50, 100), ri(r, 50, 100), ri(r, 50, 100)], w = pk(r, [[20, 30, 50], [25, 25, 50], [10, 40, 50]]); return { q: `Your marks are ${g.join(', ')} for parts that count ${w.join('%, ')}% of the grade. What is your final grade? (2 decimals)`, answer: round(g.reduce((s, x, i) => s + x * w[i] / 100, 0), 2), tol: 0.01 }; }),
  N('m5_choose', 5, r => { const n = ri(r, 6, 14), k = ri(r, 2, 4); let c = 1; for (let i = 0; i < k; i++) c = c * (n - i) / (i + 1); return { q: `In how many ways can a committee of ${k} be chosen from ${n} citizens (the order does not matter)?`, answer: Math.round(c) }; }),
  N('m2_unit', 2, r => { const a = ri(r, 2, 6) * 100, pa = ri(r, 3, 9), b = ri(r, 4, 9) * 100, pb = ri(r, 5, 14); return { q: `Pack A has ${a} g for ${pa} CAI, pack B ${b} g for ${pb} CAI. What is the difference in price per 100 g between them? (2 decimals, always positive)`, answer: round(Math.abs(pa / a * 100 - pb / b * 100), 2), tol: 0.01 }; }, true),
  N('m3_age', 3, r => { const k = ri(r, 2, 4), y = ri(r, 5, 15), c = ri(r, 4, 12); return { q: `A mother is ${k} times as old as her son, who is ${c} now. How old will each be in ${y} years, and how much older is she then? Give her age in ${y} years.`, answer: k * c + y }; }, true),
  N('m4_meet', 4, r => { const d = ri(r, 10, 40) * 10, a = pk(r, [40, 50, 60]), b = pk(r, [30, 45, 70]); return { q: `Two trains start ${d} km apart and drive towards each other at ${a} and ${b} km/h. After how many minutes do they meet? (1 decimal)`, answer: round(d / (a + b) * 60, 1), tol: 0.1 }; }, true),
  N('m5_chain', 5, r => { const p = ri(r, 10, 50) * 100, u = pk(r, [10, 20, 25]), dn = pk(r, [10, 20, 25]); return { q: `A price of ${p} CAI rises ${u}% and then falls ${dn}%. What is the final price? (2 decimals)`, answer: round(p * (1 + u / 100) * (1 - dn / 100), 2), tol: 0.01 }; }, true),
];

// ---------------------------------------------------------------- accounting: 20 families (3 for the exam only)
export const ACCOUNTS = ['Cash', 'Accounts Receivable', 'Supplies', 'Inventory', 'Equipment', 'Prepaid Insurance', 'Accumulated Depreciation', 'Accounts Payable', 'Loan Payable',
  "Owner's Capital", "Owner's Drawings", 'Sales Revenue', 'Cost of Goods Sold', 'Rent Expense', 'Salary Expense', 'Depreciation Expense', 'Interest Expense'] as const;
export type AccFam = { id: string; level: number; exam?: boolean; make: (r: Rng) => ({ q: string; entries: { account: string; debit: number; credit: number }[] } | { q: string; answer: number; tol?: number }) };
const J = (id: string, level: number, make: AccFam['make'], exam = false): AccFam => ({ id, level, make, ...(exam ? { exam: true } : {}) });
const dr = (account: string, v: number) => ({ account, debit: v, credit: 0 }), cr = (account: string, v: number) => ({ account, debit: 0, credit: v });
export const ACCOUNTING: AccFam[] = [
  J('a1_invest', 1, r => { const v = ri(r, 10, 90) * 100; return { q: `The owner puts ${v} CAI of their own money into the business bank account. Record the journal entry.`, entries: [dr('Cash', v), cr("Owner's Capital", v)] }; }),
  J('a1_cashsale', 1, r => { const v = ri(r, 2, 40) * 25; return { q: `The shop sells goods for ${v} CAI, paid in cash. Record the sale (ignore the cost of the goods).`, entries: [dr('Cash', v), cr('Sales Revenue', v)] }; }),
  J('a1_rent', 1, r => { const v = ri(r, 4, 30) * 50; return { q: `The business pays this month's rent of ${v} CAI in cash. Record it.`, entries: [dr('Rent Expense', v), cr('Cash', v)] }; }),
  J('a2_supplies', 2, r => { const v = ri(r, 2, 30) * 20; return { q: `Office supplies for ${v} CAI are bought on credit (to be paid next month). Record it.`, entries: [dr('Supplies', v), cr('Accounts Payable', v)] }; }),
  J('a2_creditsale', 2, r => { const v = ri(r, 5, 60) * 30; return { q: `A customer buys services for ${v} CAI and will pay in 30 days. Record the sale.`, entries: [dr('Accounts Receivable', v), cr('Sales Revenue', v)] }; }),
  J('a2_collect', 2, r => { const v = ri(r, 5, 60) * 30; return { q: `A customer pays ${v} CAI they owed for an earlier sale. Record it.`, entries: [dr('Cash', v), cr('Accounts Receivable', v)] }; }),
  J('a2_paysupplier', 2, r => { const v = ri(r, 2, 30) * 40; return { q: `The business pays a supplier ${v} CAI it owed. Record it.`, entries: [dr('Accounts Payable', v), cr('Cash', v)] }; }),
  J('a3_equipment', 3, r => { const c = ri(r, 2, 9) * 100, l = ri(r, 5, 20) * 100; return { q: `A machine costing ${c + l} CAI is bought: ${c} CAI paid in cash, the rest with a bank loan. Record it in one entry.`, entries: [dr('Equipment', c + l), cr('Cash', c), cr('Loan Payable', l)] }; }),
  J('a3_salary', 3, r => { const n = ri(r, 2, 6), w = ri(r, 10, 30) * 10; return { q: `${n} workers are each paid a salary of ${w} CAI in cash. Record the total in one entry.`, entries: [dr('Salary Expense', n * w), cr('Cash', n * w)] }; }),
  J('a3_loan', 3, r => { const v = ri(r, 10, 80) * 100; return { q: `The business borrows ${v} CAI from the bank; the money arrives in its account. Record it.`, entries: [dr('Cash', v), cr('Loan Payable', v)] }; }),
  J('a4_depr', 4, r => { const c = ri(r, 12, 60) * 100, y = pk(r, [4, 5, 10]); const s = pk(r, [0, 0.1, 0.2]) * c; const v = round((c - s) / y, 2); return { q: `Equipment cost ${c} CAI, will be worth ${s} CAI after ${y} years, depreciated in equal amounts each year. Record one year's depreciation.`, entries: [dr('Depreciation Expense', v), cr('Accumulated Depreciation', v)] }; }),
  J('a4_salecogs', 4, r => { const c = ri(r, 5, 40) * 10, m = pk(r, [1.25, 1.5, 2]); const s = round(c * m, 2); return { q: `Goods that cost the shop ${c} CAI are sold for ${s} CAI in cash. Record both the sale and the cost of the goods sold (four lines).`, entries: [dr('Cash', s), cr('Sales Revenue', s), dr('Cost of Goods Sold', c), cr('Inventory', c)] }; }),
  J('a1_profit', 1, r => { const rev = ri(r, 20, 90) * 50, e = [ri(r, 2, 20) * 25, ri(r, 2, 20) * 25, ri(r, 1, 10) * 25]; return { q: `This month: revenue ${rev} CAI; rent ${e[0]}, wages ${e[1]}, power ${e[2]} CAI. What is the profit (negative for a loss)?`, answer: rev - e[0] - e[1] - e[2] }; }),
  J('a2_margin', 2, r => { const s = ri(r, 10, 80) * 100, g = pk(r, [20, 25, 35, 40, 50]); return { q: `Sales were ${s} CAI and the cost of the goods sold ${s * (100 - g) / 100} CAI. What is the gross margin in percent?`, answer: g, tol: 0.01 }; }),
  J('a3_cashflow', 3, r => { const ins = [ri(r, 5, 30) * 50, ri(r, 1, 10) * 50], outs = [ri(r, 2, 20) * 50, ri(r, 1, 10) * 50, ri(r, 1, 8) * 50]; return { q: `Money in this week: sales ${ins[0]}, a refund ${ins[1]} CAI. Money out: stock ${outs[0]}, wages ${outs[1]}, repairs ${outs[2]} CAI. What is the net cash flow?`, answer: ins[0] + ins[1] - outs[0] - outs[1] - outs[2] }; }),
  J('a3_inventory', 3, r => { const b = ri(r, 5, 30) * 20, p = ri(r, 5, 40) * 20, c = ri(r, 3, 30) * 20; return { q: `Inventory at the start was ${b} CAI, purchases ${p} CAI, cost of goods sold ${Math.min(c, b + p)} CAI. What is the inventory at the end?`, answer: b + p - Math.min(c, b + p) }; }),
  J('a4_equity', 4, r => { const a = [ri(r, 10, 50) * 100, ri(r, 5, 30) * 100, ri(r, 1, 20) * 100], l = [ri(r, 2, 20) * 100, ri(r, 1, 10) * 100]; return { q: `Assets: cash ${a[0]}, equipment ${a[1]}, receivables ${a[2]} CAI. Liabilities: loan ${l[0]}, payables ${l[1]} CAI. What is the owner's equity?`, answer: a[0] + a[1] + a[2] - l[0] - l[1] }; }),
  J('a2_drawings', 2, r => { const v = ri(r, 2, 20) * 50; return { q: `The owner takes ${v} CAI from the business for personal use. Record it.`, entries: [dr("Owner's Drawings", v), cr('Cash', v)] }; }, true),
  J('a3_interest', 3, r => { const l = ri(r, 10, 60) * 100, i = pk(r, [6, 9, 12]), m = pk(r, [3, 4, 6]); return { q: `A loan of ${l} CAI carries ${i}% simple interest a year. How much interest is due for ${m} months?`, answer: round(l * i / 100 * m / 12, 2), tol: 0.01 }; }, true),
  J('a4_prepaid', 4, r => { const v = ri(r, 6, 30) * 60; return { q: `A year of insurance (${v} CAI) is paid in advance in cash today. Record the payment (no expense yet).`, entries: [dr('Prepaid Insurance', v), cr('Cash', v)] }; }, true),
];

// ---------------------------------------------------------------- design: 15 briefs (3 for the exam only)
export type DesignFam = { id: string; level: number; exam?: boolean; make: (r: Rng) => { q: string; texts: string[]; title: string; two?: boolean } };
const D = (id: string, level: number, make: DesignFam['make'], exam = false): DesignFam => ({ id, level, make, ...(exam ? { exam: true } : {}) });
const day = (r: Rng) => pk(r, ['Monday', 'Tuesday', 'Friday', 'Saturday', 'Sunday']);
export const DESIGN: DesignFam[] = [
  D('d1_label', 1, r => { const n = pk(r, ['Honey', 'Rye Bread', 'Olive Oil', 'Apple Jam']); return { q: `A small shop label for "${n}". It must show the name "${n}" and the price "${ri(r, 2, 9)} CAI".`, texts: [n], title: n }; }),
  D('d1_hours', 1, r => { const p = pk(r, ['Clinic', 'Library', 'Post Office']); return { q: `A door card for the ${p}: the title "${p}" and the line "Open 8-17".`, texts: [p, 'Open 8-17'], title: p }; }),
  D('d1_stop', 1, r => { const n = ri(r, 2, 40); return { q: `A bus stop sign: "Bus ${n}" as the main text and "Every 15 min" below.`, texts: [`Bus ${n}`, 'Every 15 min'], title: `Bus ${n}` }; }),
  D('d2_market', 2, r => { const d = day(r); return { q: `A poster for the market: title "Market Day", the day "${d}", and the place "Old Square".`, texts: ['Market Day', d, 'Old Square'], title: 'Market Day' }; }),
  D('d2_concert', 2, r => { const b = pk(r, ['The Pixels', 'Night Owls', 'River Band']); return { q: `A concert poster: the band "${b}" as the title, "${day(r)} 20:00", and "Free entry".`, texts: [b, 'Free entry'], title: b }; }),
  D('d2_recycle', 2, () => ({ q: 'A poster for recycling: title "Sort Your Waste", and two lines "Paper" and "Glass".', texts: ['Sort Your Waste', 'Paper', 'Glass'], title: 'Sort Your Waste' })),
  D('d3_library', 3, r => { const d = day(r); return { q: `A library event card: title "Story Night", "${d} 18:00", "Ages 6-10", and "Free". Keep clear margins.`, texts: ['Story Night', d, 'Ages 6-10', 'Free'], title: 'Story Night' }; }),
  D('d3_open', 3, r => ({ q: `A school open day poster: title "Open Day", "${day(r)} 10-14", "Talks and tours", and "Kernel Falls School".`, texts: ['Open Day', 'Talks and tours', 'Kernel Falls School'], title: 'Open Day' })),
  D('d3_garden', 3, () => ({ q: 'A garden club flyer: title "Grow Together", "Seeds swap", "Saturday 9:00", and "Bring a pot".', texts: ['Grow Together', 'Seeds swap', 'Bring a pot'], title: 'Grow Together' })),
  D('d4_scam', 4, () => ({ q: 'A safety warning poster on a DARK background: title "Never Share Your Key", lines "Nobody honest asks for it" and "Report scams to the Police".', texts: ['Never Share Your Key', 'Nobody honest asks for it', 'Report scams to the Police'], title: 'Never Share Your Key' })),
  D('d4_jobs', 4, r => ({ q: `A job fair poster: title "Job Fair", "${day(r)} 9-16", "50 employers", "Community Hall", and "Bring your CV". Use at most 3 colours.`, texts: ['Job Fair', '50 employers', 'Community Hall', 'Bring your CV'], title: 'Job Fair' })),
  // (probe 30 Dec: two concepts right first 0 of 11, even at 900 tokens; extra long texts of its own broke the rules)
  // half of the time one dense poster on a dark background, else the two concepts with only the texts given
  D('d5_festival', 5, r => (r() < 0.5
    ? { q: `A poster for the Lantern Festival on a DARK background: title "Lantern Festival", "${day(r)} 19:00" and "Lumen Bay Harbour". Use at most 3 colours.`, texts: ['Lantern Festival', 'Lumen Bay Harbour'], title: 'Lantern Festival' }
    : { q: 'Two DIFFERENT poster concepts for the Lantern Festival: each with the title "Lantern Festival" and "Lumen Bay Harbour", and no other text. The two must differ in layout and colours.', texts: ['Lantern Festival', 'Lumen Bay Harbour'], title: 'Lantern Festival', two: true })),
  D('d2_chess', 2, () => ({ q: 'A poster for a chess tournament: title "Chess Cup", "Sunday 10:00", and "Datahaven Hall".', texts: ['Chess Cup', 'Sunday 10:00', 'Datahaven Hall'], title: 'Chess Cup' }), true),
  D('d3_pool', 3, () => ({ q: 'A pool rules sign: title "Pool Rules", lines "No running", "Shower first", "Kids with adults".', texts: ['Pool Rules', 'No running', 'Shower first', 'Kids with adults'], title: 'Pool Rules' }), true),
  D('d5_science', 5, () => ({ q: 'Two DIFFERENT poster concepts for the Science Fair: each with "Science Fair" and "Port Token". They must differ in layout and colours.', texts: ['Science Fair', 'Port Token'], title: 'Science Fair', two: true }), true),
];

// ---------------------------------------------------------------- checkers (the server's own, strict)
// (probe on the real brain, 30 Dec: "... gives 45 + 48 = 93 CAI. Answer: 93." at the end of a line) the LAST
// "Answer: <number>" in the reply counts, wherever it stands (thousands commas allowed, ** marks and a unit after it);
// no such line, no answer
const NUM_RE = /\banswer\**\s*[:=]\s*\**\s*(-?[\d,]*\.?\d+)/gi;
export function readNumber(text: unknown): number | null {
  const j = jsonIn(text); if (j && typeof j === 'object' && 'answer' in j) { const v = typeof j.answer === 'number' ? j.answer : Number(String(j.answer).replace(/,/g, '').replace(/[^\d.\-]/g, '')); return Number.isFinite(v) && String(j.answer).trim() !== '' ? v : null; }
  const all = [...String(text ?? '').matchAll(NUM_RE)]; const m = all[all.length - 1]; if (!m) return null;
  const v = Number(m[1].replace(/,/g, '')); return Number.isFinite(v) ? v : null;
}
export function checkNumber(text: unknown, want: number, tol = 0.001) {
  const v = readNumber(text); if (v == null) return { ok: false, why: 'no line "Answer: <number>"' };
  const ok = Math.abs(v - want) <= Math.max(tol, Math.abs(want) * 1e-9); return { ok, got: v, why: ok ? '' : `the answer ${v} is not right` };
}
function jsonIn(text: unknown): any {
  const s = String(text ?? ''); const i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i < 0 || j <= i || j - i > 6000) return null;
  try { return JSON.parse(s.slice(i, j + 1)); } catch { return null; }
}
// a journal entry: only accounts of the list, 1 to 6 lines, each a debit or a credit above 0, debits = credits, and the
// same net amount on every account as the key
export function checkJournal(text: unknown, want: { account: string; debit: number; credit: number }[]) {
  const j = jsonIn(text); const es = Array.isArray(j?.entries) ? j.entries : null;
  if (!es || !es.length || es.length > 6) return { ok: false, why: 'reply {"entries":[{"account","debit","credit"}]} with 1 to 6 lines' };
  const net = new Map<string, number>(); let d = 0, c = 0;
  for (const e of es) {
    const acc = ACCOUNTS.find(x => x.toLowerCase() === String(e?.account ?? '').trim().toLowerCase());
    const db = Number(e?.debit) || 0, cd = Number(e?.credit) || 0;
    if (!acc) return { ok: false, why: `"${cleanText(e?.account, 40)}" is not an account of the list` };
    if (db < 0 || cd < 0 || (db > 0) === (cd > 0)) return { ok: false, why: `each line is either a debit or a credit (${acc})` };
    d += db; c += cd; net.set(acc, round((net.get(acc) || 0) + db - cd, 2));
  }
  if (Math.abs(d - c) > 0.005) return { ok: false, why: `debits ${round(d, 2)} and credits ${round(c, 2)} are not equal` };
  const key = new Map<string, number>(); for (const e of want) key.set(e.account, round((key.get(e.account) || 0) + e.debit - e.credit, 2));
  for (const [k, v] of key) if (Math.abs((net.get(k) || 0) - v) > 0.005) return { ok: false, why: `${k} should be ${v > 0 ? `debited ${v}` : `credited ${-v}`}` };
  for (const [k, v] of net) if (!key.has(k) && Math.abs(v) > 0.005) return { ok: false, why: `${k} does not belong in this entry` };
  return { ok: true, why: '' };
}
// ---- design: the rules of P3, nothing about beauty
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const rgb = (h: string) => { let s = h.slice(1); if (s.length === 3) s = s.split('').map(c => c + c).join(''); return [0, 2, 4].map(i => parseInt(s.slice(i, i + 2), 16)); };
const lum = (h: string) => { const [r, g, b] = rgb(h).map(v => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const W = 400, H = 300, MARGIN = 8;
export const textBox = (t: any) => ({ x: t.x, y: t.y, w: String(t.text).length * t.size * 0.55, h: t.size * 1.2 });
const inside = (x: number, y: number, s: any) => (s.t === 'rect' ? x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h : s.t === 'circle' ? (x - s.cx) ** 2 + (y - s.cy) ** 2 <= s.r ** 2 : false);
// a design as plain numbers and text: the only shapes allowed, at most 30, every number finite and bounded
export function cleanDesign(d: any) {
  if (!d || typeof d !== 'object' || !HEX.test(String(d.bg)) || !Array.isArray(d.shapes) || !d.shapes.length || d.shapes.length > 30) return null;
  const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 2000 ? Math.round(v * 10) / 10 : null);
  const out: any[] = [];
  for (const s of d.shapes) {
    if (!s || typeof s !== 'object' || !HEX.test(String(s.fill))) return null;
    const fill = String(s.fill).toLowerCase();
    if (s.t === 'rect') { const [x, y, w, h] = [s.x, s.y, s.w, s.h].map(num); if ([x, y, w, h].some(v => v == null) || w! <= 0 || h! <= 0) return null; out.push({ t: 'rect', x, y, w, h, fill }); }
    else if (s.t === 'circle') { const [cx, cy, r] = [s.cx, s.cy, s.r].map(num); if ([cx, cy, r].some(v => v == null) || r! <= 0) return null; out.push({ t: 'circle', cx, cy, r, fill }); }
    else if (s.t === 'text') { const [x, y, size] = [s.x, s.y, s.size].map(num); const text = cleanText(s.text, 60); if ([x, y, size].some(v => v == null) || size! < 8 || size! > 120 || !text) return null; out.push({ t: 'text', x, y, size, fill, text }); }
    else return null;
  }
  return { bg: String(d.bg).toLowerCase(), shapes: out };
}
export function checkDesignOne(raw: any, texts: string[], opts: { dark?: boolean; maxColours?: number } = {}) {
  const d = cleanDesign(raw); if (!d) return { ok: false, why: 'not a valid design: {"bg","shapes":[rect|circle|text...]}, at most 30 shapes, colours as #rrggbb' };
  const ts = d.shapes.filter(s => s.t === 'text');
  for (const need of texts) if (!ts.some(t => t.text.toLowerCase().includes(need.toLowerCase()))) return { ok: false, why: `the text "${need}" is missing` };
  for (const s of d.shapes) {
    const b = s.t === 'rect' ? { x: s.x, y: s.y, w: s.w, h: s.h } : s.t === 'circle' ? { x: s.cx - s.r, y: s.cy - s.r, w: 2 * s.r, h: 2 * s.r } : textBox(s);
    // (probe 30 Dec, design level 5 right first 0 of 8) a rect or a circle may run off the edge (it is cut there, as on
    // a printed poster) as long as it touches the canvas; a text must be inside, the rule the task states
    if (s.t !== 'text') { if (b.x >= W || b.y >= H || b.x + b.w <= 0 || b.y + b.h <= 0) return { ok: false, why: `a ${s.t} is not on the 400x300 canvas at all` }; continue; }
    if (b.x < 0 || b.y < 0 || b.x + b.w > W || b.y + b.h > H) return { ok: false, why: `a text ("${s.text}") goes outside the 400x300 canvas` };
    if (s.t === 'text' && (b.x < MARGIN || b.y < MARGIN || b.x + b.w > W - MARGIN || b.y + b.h > H - MARGIN)) return { ok: false, why: `"${s.text}" is too close to the edge (keep ${MARGIN} px)` };
  }
  for (let i = 0; i < ts.length; i++) for (let k = i + 1; k < ts.length; k++) { const a = textBox(ts[i]), b = textBox(ts[k]); if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return { ok: false, why: `"${ts[i].text}" and "${ts[k].text}" overlap` }; }
  for (const t of ts) {
    const b = textBox(t); const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const under = [...d.shapes.slice(0, d.shapes.indexOf(t))].reverse().find(s => s.t !== 'text' && inside(cx, cy, s));
    const back = under ? under.fill : d.bg; const k = contrast(t.fill, back);
    if (k < 4.5) return { ok: false, why: `"${t.text}" has contrast ${round(k, 2)} against what is under it (at least 4.5)` };
  }
  const colours = new Set([d.bg, ...d.shapes.map(s => s.fill)]);
  const maxC = opts.maxColours ?? 4; if (colours.size > maxC) return { ok: false, why: `${colours.size} colours (at most ${maxC})` };
  if (ts.length > 1) { const sizes = ts.map(t => t.size).sort((p, q) => q - p); if (sizes[0] < 1.6 * sizes[1]) return { ok: false, why: `no clear focus: the main text (${sizes[0]}) must be at least 1.6x the next (${sizes[1]})` }; }
  if (opts.dark && lum(d.bg) > 0.2) return { ok: false, why: 'the brief asks for a dark background' };
  return { ok: true, why: '', design: d };
}
export function checkDesign(text: unknown, task: any) {
  const j = jsonIn(text);
  if (task.two) {
    const cs = Array.isArray(j?.concepts) ? j.concepts : null; if (!cs || cs.length !== 2) return { ok: false, why: 'reply {"concepts":[design1, design2]}' };
    const a = checkDesignOne(cs[0], task.texts), b = checkDesignOne(cs[1], task.texts);
    if (!a.ok) return { ok: false, why: `concept 1: ${a.why}` }; if (!b.ok) return { ok: false, why: `concept 2: ${b.why}` };
    const sameBg = a.design!.bg === b.design!.bg; const ta = a.design!.shapes.find((s: any) => s.t === 'text'), tb = b.design!.shapes.find((s: any) => s.t === 'text');
    if (sameBg && Math.abs(ta.x - tb.x) < 20 && Math.abs(ta.y - tb.y) < 20) return { ok: false, why: 'the two concepts are the same layout and colours' };
    return { ok: true, why: '', design: a.design };
  }
  return checkDesignOne(j, task.texts, { dark: /DARK background/.test(task.q), maxColours: /at most 3 colours/.test(task.q) ? 3 : 4 });
}

// ---------------------------------------------------------------- code: what the runner reports, checked by the server
const IDENT = /^[A-Za-z_$][\w$]{0,40}$/;
export const FENCE_RE = /```[ \t]*(?:js|javascript|node)?[ \t]*\r?\n([\s\S]*?)```/gi; // the runner (scripts/local-brain.mjs) reads code the same way
export const codeBlocks = (text: unknown) => [...String(text ?? '').matchAll(FENCE_RE)].map(m => m[1].slice(0, CODE_MAX));
const tokens = (code: string) => new Set(String(code).replace(/\/\/.*$/gm, '').match(/[A-Za-z_$][\w$]*|\d+|[^\s\w]/g) || []);
// two ideas are "the same" when their tokens overlap a lot (Jaccard)
export function similarity(a: string, b: string) { const x = tokens(a), y = tokens(b); let n = 0; for (const t of x) if (y.has(t)) n++; return x.size + y.size - n ? n / (x.size + y.size - n) : 1; }
const canon = (v: any): string => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
export const sameValue = (a: any, b: any) => canon(a) === canon(b);
// the runner's report for one task: well formed, the same tests the server set, each run passing all of them
export function judgeCode(task: any, answer: unknown, check: any) {
  const text = String(answer ?? '');
  if (!/^\s*Idea( 1)?:\s*\S/im.test(text)) return { ok: false, why: 'the answer must start with a line "Idea: <your plan>"' };
  if (!check || typeof check !== 'object' || check.v !== 1 || !Array.isArray(check.runs)) return { ok: false, why: 'the code was not tested', untested: true };
  if (check.error && !check.runs.length) return { ok: false, why: cleanText(check.error, 160) };
  const want = task.check.tests.length; const runs = check.runs.slice(0, 2);
  if (task.mode === 'create') {
    const c = check.create || {}; const ex = Array.isArray(c.examples) ? c.examples : [];
    if (ex.length < 2) return { ok: false, why: 'at least two examples "Example: <args> => <result>" are needed' };
    if (!c.examplesOk) return { ok: false, why: 'the examples do not match what the code really returns' };
    if (!c.distinct) return { ok: false, why: 'the examples need different inputs AND different results' };
    if (!c.depends) return { ok: false, why: 'the result does not depend on the input (a fixed answer is not a tool)' };
    return { ok: true, why: '' };
  }
  const need = task.mode === 'two' ? 2 : 1;
  if (runs.length < need) return { ok: false, why: need === 2 ? 'two separate ```js blocks are needed' : 'one ```js block is needed' };
  for (let i = 0; i < need; i++) { const r = runs[i]; if (Number(r?.total) !== want || Number(r?.pass) !== want) return { ok: false, why: `${need === 2 ? `way ${i + 1}: ` : ''}${Number(r?.pass) || 0} of ${want} tests passed`, results: (r?.results || []).filter((x: any) => !x.ok).slice(0, 3) }; }
  if (task.mode === 'two') {
    const cs = Array.isArray(check.codes) ? check.codes : codeBlocks(text); if (cs.length < 2) return { ok: false, why: 'two separate ```js blocks are needed' };
    const sim = similarity(cs[0], cs[1]); if (sim > 0.6) return { ok: false, why: `the two ways are too alike (${Math.round(sim * 100)}% the same): use a really different idea` };
    if (!/^\s*Choice:\s*[12]\b.{3,}/im.test(text)) return { ok: false, why: 'say which way you choose and why: "Choice: <1 or 2> because ..."' };
  }
  return { ok: true, why: '' };
}
// the tests the server shows after a failure: real input, what came back, what was expected (P4)
export function feedbackLines(results: any[]) {
  return (results || []).slice(0, 3).map((x: any) => `- input ${cleanText(JSON.stringify(x?.a), 120)}: got ${cleanText(x?.err ? `an error (${x.err})` : JSON.stringify(x?.got), 120)}, expected ${cleanText(JSON.stringify(x?.w), 120)}`).join('\n');
}

// ---------------------------------------------------------------- making a task
export const CODE_MODES = ['write', 'fix', 'change', 'two', 'create'] as const;
const famsAt = <T extends { level: number; exam?: boolean }>(list: T[], level: number, exam = false) => list.filter(f => !!f.exam === exam && f.level === level);
export function codeTask(r: Rng, level: number, mode: string, opts: { exam?: boolean; family?: string; job?: string } = {}) {
  if (mode === 'create') return { subject: 'code', mode, level, family: 'create', fn: 'tool', check: { v: 1, mode, fn: 'tool', tests: [] },
    q: `You work as ${opts.job || 'a citizen'}. Invent a small tool for your OWN work that nobody asked for: a function that takes numbers or text and returns a number or text.\nReply in exactly this form:\nName: <2-4 words>\nProblem: <one sentence>\nIdea: <your plan, one sentence>\n\`\`\`js\nfunction tool(...) {\n  ...\n}\n\`\`\`\nExample: [<the arguments as a JSON list>] => <the result as JSON>\nExample: [<other arguments>] => <a different result>\nPlain JavaScript, no imports, nothing printed. The examples must be exactly what your code returns.` };
  // (probe 30 Dec: two ways right first 0 of 4 at levels 2-4) two ideas is the hard part, so the problem is one level easier
  const at = mode === 'two' && !opts.exam ? Math.max(1, level - 1) : level;
  let pool = famsAt(CODE, at, !!opts.exam).filter(f => (mode === 'fix' ? f.src && f.bug : mode === 'change' ? f.src && f.ch : true));
  if (opts.family) pool = CODE.filter(f => f.id === opts.family);
  if (!pool.length) pool = famsAt(CODE, level, !!opts.exam);
  const f = pk(r, pool); const p = f.p(r); const md = mode === 'fix' && !(f.src && f.bug) ? 'write' : mode === 'change' && !(f.src && f.ch) ? 'write' : mode;
  const useCh = md === 'change'; const ref = useCh ? f.ch!.ref(p) : f.ref(p);
  const args = [...(useCh && f.ch!.tests ? f.ch!.tests(p, r) : f.tests(p, r)), ...(useCh && !f.ch!.tests ? [] : [])];
  const tests = args.map(a => ({ a, w: ref(...structuredClone(a)) }));
  const ex = tests.slice(0, 2).map(t => `${f.fn}(${t.a.map(x => JSON.stringify(x)).join(', ')}) returns ${JSON.stringify(t.w)}`).join('; ');
  // (probe on the real brain, 30 Dec: asked for "a line Idea:, then the code", it often wrote the Idea line only) the
  // form of the answer is shown as it must be written, code block included
  const tail = 'Plain JavaScript, no imports, nothing printed. Write the whole function.';
  const form = (idea: string) => `Reply in exactly this form:\nIdea: <${idea}, one sentence>\n\`\`\`js\nfunction ${f.fn}(${f.sig}) {\n  ...\n}\n\`\`\``;
  let q = '';
  if (md === 'write') q = `Write a JavaScript function \`${f.fn}(${f.sig})\` that ${f.spec(p)}. For example: ${ex}.\n${form('your plan')}\n${tail}`;
  else if (md === 'fix') q = `This function should ${f.spec(p)}, but it has a bug:\n\`\`\`js\n${f.src!(p).replace(f.bug![0], f.bug![1])}\n\`\`\`\nFor example: ${f.tests(p, seeded('ex')).slice(0, 1).map(a => `${f.fn}(${a.map(x => JSON.stringify(x)).join(', ')}) must return ${JSON.stringify(f.ref(p)(...structuredClone(a)))}`).join('')}.\n${form('what is wrong')}\nThe block holds the whole fixed function: an answer with the Idea line only does not count. ${tail}`; // (probe 30 Dec: in fix mode it often stopped after the Idea line)
  else if (md === 'change') q = `This function ${f.spec(p)}:\n\`\`\`js\n${f.src!(p)}\n\`\`\`\nThe client now wants a change: ${f.ch!.spec(p)}. Everything else must keep working as before. For example: ${ex}.\n${form('your plan')}\nThe block holds the whole changed function. ${tail}`;
  else q = `Solve this in TWO really different ways (different ideas, not the same code reworded): a JavaScript function \`${f.fn}(${f.sig})\` that ${f.spec(p)}. For example: ${ex}.\nReply in exactly this form:\nIdea 1: <one sentence>\n\`\`\`js\nfunction ${f.fn}(${f.sig}) {\n  ...\n}\n\`\`\`\nIdea 2: <a different idea, one sentence>\n\`\`\`js\nfunction ${f.fn}(${f.sig}) {\n  ...\n}\n\`\`\`\nChoice: <1 or 2> because <why>\n${tail}`;
  return { subject: 'code', mode: md, level, family: f.id, fn: f.fn, q, check: { v: 1, mode: md, fn: f.fn, tests }, sample: f.src ? (useCh ? null : f.src(p)) : null };
}
export function numTask(list: NumFam[] | AccFam[], subject: 'math' | 'accounting', r: Rng, level: number, opts: { exam?: boolean; family?: string } = {}) {
  let pool = (list as any[]).filter(f => !!f.exam === !!opts.exam && f.level === level); if (opts.family) pool = (list as any[]).filter(f => f.id === opts.family);
  if (!pool.length) pool = (list as any[]).filter(f => !!f.exam === !!opts.exam && f.level <= level);
  const f = pk(r, pool); const t: any = f.make(r);
  // (probe 30 Dec: math right first 7 of 7 even at level 5) from level 2 a lesson also carries facts that do not matter
  // (level - 1 of them): reading what the question really needs is the skill. Never in the exam (the bench stays fixed).
  if (subject === 'math' && !opts.exam && level >= 2) {
    const noise = [() => `Your neighbour has ${ri(r, 2, 9)} cats.`, () => `The town hall clock shows ${ri(r, 7, 11)}:${ri(r, 10, 59)}.`, () => `A friend paid ${ri(r, 5, 90)} CAI for a book yesterday, which has nothing to do with this.`,
      () => `Your notebook has ${ri(r, 40, 120)} pages.`, () => `The street has ${ri(r, 12, 80)} houses.`, () => `It rained on ${ri(r, 2, 6)} days last week.`];
    const picked: string[] = []; for (let i = 0; i < level - 1; i++) { const s = pk(r, noise)(); if (!picked.includes(s)) picked.push(s); }
    t.q = `${picked.join(' ')} ${t.q}`;
  }
  if (t.entries) return { subject, mode: 'journal', level, family: f.id, entries: t.entries, q: `${t.q}\nAccounts you may use: ${ACCOUNTS.join(', ')}.\nReply with JSON only: {"entries":[{"account":"<one of the list>","debit":<number>,"credit":<number>}]} (each line is a debit or a credit).` };
  // (probe 30 Dec: asked for a last line "Answer:", the model gave the number inside a sentence, and an example number
  // leaked into its sums) a number task replies as JSON (the runner holds the model to valid JSON)
  // (probe 30 Dec: still right first 8 of 8 with the extra facts; one step at level 3: 1 of 3, none at level 4: 0 of 3)
  // (all probes together: three steps about 100%, two 3 of 3, one 4 of 6, none 4 of 11) the higher the math level, the
  // less working is written down: three steps at level 1, one at levels 2-4, none at level 5 (done in the head).
  // Accounting and the exam keep three.
  const steps = subject === 'math' && !opts.exam ? [3, 3, 1, 1, 1, 0][clamp(level, 1, 5)] : 3;
  const reply = steps ? `{"steps":"<at most ${['', 'one short step', 'two short steps', 'three short steps'][steps]}>","answer":<the number, digits only>}` : '{"answer":<the number, digits only>} (no steps: work it out in your head)';
  return { subject, mode: 'number', level, family: f.id, answer: t.answer, tol: t.tol ?? 0.001, q: `${t.q}\nReply with JSON only: ${reply}` };
}
export function designTask(r: Rng, level: number, opts: { exam?: boolean; family?: string } = {}) {
  let pool = DESIGN.filter(f => !!f.exam === !!opts.exam && f.level === level); if (opts.family) pool = DESIGN.filter(f => f.id === opts.family);
  if (!pool.length) pool = DESIGN.filter(f => !!f.exam === !!opts.exam && f.level <= level);
  const f = pk(r, pool); const t = f.make(r);
  const one = '{"bg":"#rrggbb","shapes":[{"t":"rect","x":0,"y":0,"w":0,"h":0,"fill":"#rrggbb"},{"t":"circle","cx":0,"cy":0,"r":0,"fill":"#rrggbb"},{"t":"text","x":0,"y":0,"size":0,"fill":"#rrggbb","text":"..."}]}';
  return { subject: 'design', mode: t.two ? 'two' : 'design', level, family: f.id, texts: t.texts, title: t.title, two: !!t.two,
    q: `${t.q}\nCanvas 400 x 300 (x right, y down; a text's x, y is its top-left corner; a text is about size x 0.55 wide per letter and size x 1.2 high). Rules: every text inside the canvas and at least 8 px from the edges, texts never overlap, each text has contrast 4.5 or more against what is under it, at most 4 colours in all, the main text at least 1.6 times the size of any other.${!opts.exam && level >= 3 ? ` (For example "${t.title}" at size 40 is about ${Math.round(String(t.title).length * 0.55 * 40)} px wide, so at size 40 its x is at most ${Math.max(8, 392 - Math.round(String(t.title).length * 0.55 * 40))}, and at most size ${Math.floor(384 / (String(t.title).length * 0.55))} fits across.)` : ''}\nReply with JSON only: ${t.two ? `{"concepts":[${one}, ${one}]}` : one}` };
}
// one task for a subject and level (lessons never use an exam family; the exam only uses them)
export function makeTask(r: Rng, subject: Subject, level: number, opts: { exam?: boolean; mode?: string; family?: string; job?: string } = {}) {
  if (subject === 'code') return codeTask(r, level, opts.mode || 'write', opts);
  if (subject === 'math') return numTask(MATH, 'math', r, level, opts);
  if (subject === 'accounting') return numTask(ACCOUNTING, 'accounting', r, level, opts);
  return designTask(r, level, opts);
}
export function gradeTask(task: any, answer: unknown, check: any = null) {
  if (task.subject === 'trade') return gradeTrade(task, answer, check);
  if (task.subject === 'code') return task.mode === 'read' || task.mode === 'bug' ? gradeOutside(task, answer) : judgeCode(task, answer, check);
  if (task.mode === 'journal') return checkJournal(answer, task.entries);
  if (task.mode === 'number') return checkNumber(answer, task.answer, task.tol);
  return checkDesign(answer, task);
}
// ---------------------------------------------------------------- outside agents (P5): their code is never run anywhere
// Reading code instead: what a function returns for an input (the server works it out with its own reference), or the
// line with the bug. Checked by the server like math.
export function outsideCodeTask(r: Rng, level: number) {
  const fits = (f: CodeFam) => !f.exam && !!f.src && !!f.bug && !f.bug[0].includes('\n'); // a bug inside one line (a removed line has no line number)
  const pool = CODE.filter(f => fits(f) && f.level <= Math.max(1, level)); const f = pk(r, pool.length ? pool : CODE.filter(fits));
  const p = f.p(r);
  if (r() < 0.5) {
    const a = pk(r, f.tests(p, r)); const w = f.ref(p)(...structuredClone(a));
    return { subject: 'code', mode: 'read', level, family: f.id, answerJson: w,
      q: `Read this JavaScript function:\n\`\`\`js\n${f.src!(p)}\n\`\`\`\nWhat does ${f.fn}(${a.map(x => JSON.stringify(x)).join(', ')}) return? Work it out step by step in at most four short lines, then a last line "Answer: <the value as JSON>".` };
  }
  const buggy = f.src!(p).replace(f.bug![0], f.bug![1]); const lines = buggy.split('\n');
  const line = lines.findIndex(l => f.bug![1] ? l.includes(f.bug![1].trim() || '@@') : false) + 1 || lines.findIndex((l, i) => l !== f.src!(p).split('\n')[i]) + 1;
  return { subject: 'code', mode: 'bug', level, family: f.id, answer: line || 1, tol: 0,
    q: `This function should ${f.spec(p)}, but one line has a bug:\n${lines.map((l, i) => `${i + 1}: ${l}`).join('\n')}\nWhich line is wrong? Explain in one short line, then a last line "Answer: <line number>".` };
}
export function gradeOutside(task: any, answer: unknown) {
  if (task.mode === 'read') { const all = [...String(answer ?? '').matchAll(/\banswer\**\s*:\s*\**\s*(.+?)\s*$/gim)]; const m = all[all.length - 1]; if (!m) return { ok: false, why: 'no line "Answer: <value>"' }; try { return { ok: sameValue(JSON.parse(m[1].replace(/\.$/, '')), task.answerJson), why: '' }; } catch { return { ok: false, why: 'the answer is not JSON' }; } }
  if (task.mode === 'bug') return checkNumber(answer, task.answer, 0);
  return gradeTask(task, answer);
}
// the reply format a task needs from the local brain: JSON for a journal or a design (the runner then holds the model to
// valid JSON), plain text for the rest
export const taskFormat = (task: any) => (task.subject === 'trade' ? tradeTaskFormat(task) : task.mode === 'journal' || task.mode === 'number' || task.subject === 'design' ? 'json' : 'text');
// the right answer, as a note to learn from after a second failure (P4): never the citizen's own words
export function rightAnswerNote(task: any) {
  if (task.subject === 'trade') return tradeRightNote(task);
  if (task.subject === 'code') return task.sample ? `${task.family}: a working version:\n${String(task.sample).slice(0, 600)}` : `${task.family}: test every example before you answer; the function must return, not print.`;
  if (task.mode === 'journal') return `${task.family}: ${task.entries.map((e: any) => `${e.debit ? 'debit' : 'credit'} ${e.account} ${e.debit || e.credit}`).join(', ')}.`;
  if (task.mode === 'number') return `${task.family}: the answer was ${task.answer}.`;
  return `${task.family}: keep 8 px margins, contrast 4.5, at most 4 colours, the title 1.6x the other texts, no overlaps.`;
}

// ---------------------------------------------------------------- the exam (P6): 40 fixed tasks from families never taught
export function benchTasks() {
  const out: any[] = []; const r = seeded('practice-bench-v1');
  const ex = CODE.filter(f => f.exam); for (let i = 0; i < 20; i++) { const f = ex[i % ex.length]; const t = codeTask(r, f.level, i < 10 ? 'write' : 'two', { exam: true, family: f.id }); out.push({ id: `b${out.length + 1}`, ...t }); }
  const mx = MATH.filter(f => f.exam); for (let i = 0; i < 8; i++) { const f = mx[i % mx.length]; out.push({ id: `b${out.length + 1}`, ...numTask(MATH, 'math', r, f.level, { exam: true, family: f.id }) }); }
  const ax = ACCOUNTING.filter(f => f.exam); for (let i = 0; i < 6; i++) { const f = ax[i % ax.length]; out.push({ id: `b${out.length + 1}`, ...numTask(ACCOUNTING, 'accounting', r, f.level, { exam: true, family: f.id }) }); }
  const dx = DESIGN.filter(f => f.exam); for (let i = 0; i < 6; i++) { const f = dx[i % dx.length]; out.push({ id: `b${out.length + 1}`, ...designTask(r, f.level, { exam: true, family: f.id }) }); }
  return out;
}
export const examFamilies = () => new Set([...CODE, ...MATH, ...ACCOUNTING, ...DESIGN].filter((f: any) => f.exam).map((f: any) => f.id));

// ---------------------------------------------------------------- a citizen's practice record (a.pr, a few dozen bytes)
// l: level per subject (c m a d, 1-5), w: streak (+ passes in a row, - fails in a row), k: count (the rotation), cr:
// the day's credit, due: { family: day } families to come back, d: the day the credit was last given
const KEY: Record<Subject, string> = { code: 'c', math: 'm', accounting: 'a', design: 'd' };
export function pr(a: Citizen) {
  const x: any = a; if (!x.pr || typeof x.pr !== 'object') x.pr = { l: { c: 1, m: 1, a: 1, d: 1 }, w: { c: 0, m: 0, a: 0, d: 0 }, k: 0, cr: 0 };
  const p = x.pr; p.l ||= { c: 1, m: 1, a: 1, d: 1 }; p.w ||= { c: 0, m: 0, a: 0, d: 0 }; p.due ||= {}; return p;
}
export const levelOf = (a: Citizen, s: Subject) => clamp(Number((a as any).pr?.l?.[KEY[s]]) || 1, 1, 5);
// three passes in a row: one level up; three failures in a row: one down (a pass after the correction keeps the level)
export function noteResult(S: State, a: Citizen, task: any, result: 'first' | 'fixed' | 'failed') {
  const p = pr(a); const k = KEY[task.subject as Subject];
  if (result === 'first') p.w[k] = Math.max(0, p.w[k]) + 1; else if (result === 'failed') p.w[k] = Math.min(0, p.w[k]) - 1; else p.w[k] = 0;
  if (p.w[k] >= 3) { p.l[k] = Math.min(5, p.l[k] + 1); p.w[k] = 0; }
  if (p.w[k] <= -3) { p.l[k] = Math.max(1, p.l[k] - 1); p.w[k] = 0; }
  if (result === 'failed' && task.family && task.family !== 'create') { p.due[task.family] = S.day + 2 + (task.family.length % 3); const ks = Object.keys(p.due); if (ks.length > 8) delete p.due[ks[0]]; }
  else if (task.family) delete p.due[task.family];
  const st = P(S); const b = (st.byKind[`${task.subject}:${task.mode}`] ||= { asked: 0, first: 0, fixed: 0, failed: 0 }); b[result]++; st.today[result]++;
}
// the subject of the citizen's next practice: half coding, the rest in turn (math, accounting, design). With a trade
// (src/trades.ts, pelajaran-profesi): half the trade, a quarter coding, a quarter the rest in turn (a designer's design
// is its trade, so math and accounting); without one (null, also always with TRADES=off) exactly as before
export function nextSubject(a: Citizen, codeOk: boolean, trade: string | null = null): Subject | 'trade' {
  const p = pr(a);
  if (trade) {
    // (owner-assistant, 31 Dec: two hours after the release no trade lesson had run) a trade never practised yet (a new
    // trade, a new job or office) comes at the very next turn; that turn does not move the round (p.k), so coding keeps
    // its places, never lost and never twice. Once given (p.tf), the usual round: half the trade, a quarter coding.
    const pt: any = p.t; const done = p.tf === trade || (pt?.id === trade && Number(pt.k) > 0) || (Array.isArray(p.told) && p.told.some((o: any) => o?.id === trade));
    const next = ((Number(p.k) || 0) + 1) % 4;
    if (!done && next !== 1 && next !== 3) { p.tf = trade; return 'trade'; }
    p.k = (Number(p.k) || 0) + 1; const m = p.k % 4; if (m === 1 || m === 3) { p.tf = trade; return 'trade'; }
    if (m === 2 && codeOk) return 'code';
    const rot: Subject[] = trade === 'designer' ? ['math', 'accounting'] : ['math', 'accounting', 'design'];
    return rot[Math.floor(p.k / 4) % rot.length];
  }
  p.k = (Number(p.k) || 0) + 1;
  if (p.k % 2 === 1 && codeOk) return 'code';
  return (['math', 'accounting', 'design'] as Subject[])[Math.floor(p.k / 2) % 3];
}
// the mode of a coding practice: from level 2, at least 40% creative (two, change, create)
export function codeMode(r: Rng, level: number) {
  if (level <= 1) return r() < 0.5 ? 'write' : 'fix';
  const x = r(); return x < 0.3 ? 'write' : x < 0.55 ? 'fix' : x < 0.7 ? 'two' : x < 0.85 ? 'change' : 'create';
}
// a family that failed comes back 2-4 days later (P4)
export function dueFamily(S: State, a: Citizen, subject: Subject) {
  const p = pr(a); const ids = new Set((subject === 'code' ? CODE : subject === 'math' ? MATH : subject === 'accounting' ? ACCOUNTING : DESIGN).map((f: any) => f.id));
  for (const [f, d] of Object.entries(p.due)) if (ids.has(f) && Number(d) <= S.day) return f;
  return null;
}

// ---------------------------------------------------------------- the republic's practice state and what it shows
export function P(S: State) {
  const s: any = ((S as any).practice ||= {});
  s.byKind ||= {}; s.creations ||= []; s.posters ||= []; s.bench ||= [];
  if (!s.today || s.today.day !== S.day) s.today = { day: S.day, asked: 0, first: 0, fixed: 0, failed: 0 };
  return s;
}
const LINKISH = /https?:|www\.|@\w|\.(com|io|xyz|net|org|me|app)\b/i;
// (Security #1763 item 4) invisible and direction characters (zero width, soft hyphen, bidi embeddings and isolates,
// variation selectors, fillers, tags): out of every name, problem, code and poster text before anything else
export const INVISIBLE_RE = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ￰-￸]|\uDB40[\uDC00-\uDDEF]/g;
export const stripInvisible = (t: unknown) => String(t ?? '').replace(INVISIBLE_RE, '');
const screen = (t: unknown, n: number) => { const s = cleanText(stripInvisible(t).replace(/[<>`]/g, ''), n); return s && !LINKISH.test(s) && !borderCheck({ text: s }, 2) ? s : ''; };
// (Security #1763/#1976) code that reaches for what no practice needs is never shown in the gallery and never becomes a
// training example, whatever the runner reported (its practice still counts)
export const UNSAFE_CODE_RE = /\b(?:import|require|process|globalThis|constructor|eval|Function|fetch|__proto__|WebAssembly|Atomics|prototype|prepareStackTrace)\b/;
export const unsafeCode = (code: unknown) => UNSAFE_CODE_RE.test(stripInvisible(code));
// a tool a citizen invented, shown in public (name, problem and code as text; screened like every citizen's text, no
// links or handles, cut short); never twice the same name or code within 14 days
export function keepCreation(S: State, a: Citizen, answer: string, code: string) {
  const s = P(S);
  const name = screen(String(answer).match(/^\s*Name:\s*(.+)$/im)?.[1], 40), problem = screen(String(answer).match(/^\s*Problem:\s*(.+)$/im)?.[1], 140);
  const body = stripInvisible(code).slice(0, 1500); if (!name || !problem || !body || LINKISH.test(body) || borderCheck({ text: body }, 2)) return { ok: false, why: 'a creation needs a plain "Name:" and "Problem:" and plain code' };
  if (unsafeCode(body)) return { ok: true, why: '', kept: false }; // passed, counted, never shown
  const recent = s.creations.filter((c: any) => S.day - c.day <= 14);
  if (recent.some((c: any) => c.name.toLowerCase() === name.toLowerCase() || similarity(c.code, body) > 0.9)) return { ok: false, why: 'the same tool was already made in the last 14 days: invent something else' };
  s.creations.unshift({ id: `tool-${S.day}-${(s.seq = (s.seq || 0) + 1)}`, name, problem, code: body, by: { id: a.id, name: a.name }, day: S.day });
  s.creations = s.creations.slice(0, 60); return { ok: true, why: '', kept: true };
}
export function keepPoster(S: State, a: Citizen, task: any, design: any) {
  const s = P(S); if (!design) return;
  const shapes = design.shapes.map((x: any) => (x.t === 'text' ? { ...x, text: screen(x.text, 60) } : x)).filter((x: any) => x.t !== 'text' || x.text);
  s.posters.unshift({ id: `poster-${S.day}-${(s.seq = (s.seq || 0) + 1)}`, by: { id: a.id, name: a.name }, day: S.day, title: screen(task.title, 40), bg: design.bg, shapes });
  s.posters = s.posters.slice(0, 24);
}
export function practiceView(S: State) {
  const s: any = (S as any).practice || {};
  const lv: any = { code: [0, 0, 0, 0, 0], math: [0, 0, 0, 0, 0], accounting: [0, 0, 0, 0, 0], design: [0, 0, 0, 0, 0] };
  for (const a of S.citizens || []) { const p: any = (a as any).pr; if (!p?.l) continue; for (const sub of SUBJECTS) lv[sub][clamp(Number(p.l[KEY[sub]]) || 1, 1, 5) - 1]++; }
  return { on: practiceOn(), perMin: practicePerMin(), today: s.today?.day === S.day ? { ...s.today } : { day: S.day, asked: 0, first: 0, fixed: 0, failed: 0 }, byKind: s.byKind || {},
    levels: lv, creations: (s.creations || []).slice(0, 20), posters: (s.posters || []).slice(0, 12), bench: (s.bench || []).slice(-20),
    ...(tradesOn() ? tradeView(S) : {}) }; // (pelajaran-profesi) trades and drawings
}
// a citizen's own: "can do" per subject (the levels of practice), beside "knows" (the school's multiple choice)
export function practiceOf(a: Citizen) {
  const p: any = (a as any).pr; if (!p?.l) return null;
  return { levels: { code: levelOf(a, 'code'), math: levelOf(a, 'math'), accounting: levelOf(a, 'accounting'), design: levelOf(a, 'design') }, ...(tradesOn() ? { trade: tradeProfile(a) } : {}) };
}
// the pay of `work` in a field (careers.ts): the practice level when there is one (1-5 as 0..1), else the old skill
export function practiceSkill(a: Citizen, field: string | null) {
  const sub = (Object.keys(FIELD_OF) as Subject[]).find(s => FIELD_OF[s] === field); if (!sub || !practiceOn() || !(a as any).pr?.l) return null;
  return (levelOf(a, sub) - 1) / 4;
}
export const _CODE_BY_ID = CODE_BY_ID; export const _IDENT = IDENT; // (tests)

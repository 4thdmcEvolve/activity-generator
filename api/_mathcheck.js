// Final number check on the finished text
// © 2026 4THDMC | EVOLVE LLC. All Rights Reserved.
//
// Same file in Lesson Plan, Activity and Assignment Generator.
// The AI only lists each stated result and the arithmetic behind it. The
// arithmetic itself is done here in code, because the AI writer can invent new
// problems and get the answers wrong. Wrong numbers are corrected and the text
// is checked once more. Anything still off is shown to the teacher.

import { callAnthropic, CHECK_MODEL } from './_anthropic.js';

const FUNCS = {
  sqrt: Math.sqrt, abs: Math.abs, ln: Math.log, log: Math.log10, log10: Math.log10, exp: Math.exp,
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
};

// Small arithmetic parser. Never uses eval, since the input comes from the AI.
export function calc(input) {
  const tokens = String(input).replace(/\*\*/g, '^').replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/−/g, '-')
    .match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[a-z]+\d*|[-+*/^()]|\S/gi) || [];
  let i = 0;
  const eat = (t) => (tokens[i] === t ? (i++, true) : false);
  const need = (t) => { if (!eat(t)) throw new Error('expected ' + t); };
  const sum = () => {
    let v = product();
    for (;;) { if (eat('+')) v += product(); else if (eat('-')) v -= product(); else return v; }
  };
  const product = () => {
    let v = unary();
    for (;;) { if (eat('*')) v *= unary(); else if (eat('/')) v /= unary(); else return v; }
  };
  const unary = () => (eat('-') ? -unary() : eat('+') ? unary() : power());
  const power = () => { const base = atom(); return eat('^') ? Math.pow(base, unary()) : base; };
  const atom = () => {
    if (eat('(')) { const v = sum(); need(')'); return v; }
    const t = tokens[i++];
    if (/^[\d.]/.test(t || '')) return Number(t);
    if (t === 'pi') return Math.PI;
    if (t === 'e') return Math.E;
    if (Object.hasOwn(FUNCS, t || '')) { need('('); const v = sum(); need(')'); return FUNCS[t](v); }
    throw new Error('unexpected ' + t);
  };
  const v = sum();
  if (i !== tokens.length || !Number.isFinite(v)) throw new Error('bad expression');
  return v;
}

const decimals = (s) => (String(s).split('.')[1] || '').replace(/\D/g, '').length;
const toNumber = (s) => Number(String(s).replace(/[^\d.eE-]/g, ''));

export function compare(item) {
  if (item.left !== undefined) {
    const [a, b] = [calc(item.left), calc(item.right)];
    const same = Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
    const real = same ? '=' : a > b ? '>' : '<';
    if (!['>', '<', '='].includes(item.op)) throw new Error('bad comparison');
    const show = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 2 });
    const words = { '>': 'more than', '<': 'less than', '=': 'the same as' };
    return { ok: real === item.op, correct: `${show(a)} is ${words[real]} ${show(b)}` };
  }
  const stated = toNumber(item.stated);
  if (!Number.isFinite(stated) || String(item.stated).trim() === '') throw new Error('no stated number');
  const value = calc(item.expr);
  const d = decimals(item.stated);
  // One unit in the last printed place covers normal rounding.
  const allowed = item.estimate ? Math.max(Math.abs(value) * 0.05, 10 ** -d) : 1.001 * 10 ** -d;
  const correct = value.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  return { ok: Math.abs(value - stated) <= allowed + 1e-9, correct };
}

function readJson(text) {
  const a = text.indexOf('[');
  const b = text.lastIndexOf(']');
  if (a < 0 || b < a) throw new Error('no list');
  const list = JSON.parse(text.slice(a, b + 1));
  if (!Array.isArray(list)) throw new Error('no list');
  return list;
}

async function audit(text) {
  const result = await callAnthropic({
    model: CHECK_MODEL,
    maxTokens: 6000,
    prompt: `List every calculated number in the classroom material below so a calculator can check it.

Include every worked example, practice answer, answer key value, comparison and difference. For multiple choice, include only the option marked correct.
Skip numbers that are simply given (prices, rates, dates, times, point values, step numbers) and skip any answer the material deliberately presents as a mistake for students to find.

Return ONLY a JSON array. Each item:
{"quote": "short exact snippet of the material containing the stated number", "stated": "the number exactly as printed, digits only", "expr": "arithmetic that should produce it", "estimate": false}

Also check every claim about which of two calculated results is larger, better, faster or higher, even when the material never prints the results. For example, "Option A ends with more than Option B". Each one is:
{"quote": "exact sentence making the claim", "left": "expr for the first result", "op": ">" or "<" or "=", "right": "expr for the second result"}
Use the direction the material claims, even if you think it is wrong. Include it only when the material gives all the numbers needed.
A question is not a claim. Skip "Which is better, A or B?" and anything else that asks students to decide.

Rules for expr, left and right:
- Work it out from the original numbers in that problem. Never copy a rounded intermediate value or the stated answer.
- Use only numbers, + - * / ^ ( ) and sqrt, abs, ln, log10, exp, sin, cos, tan (radians), pi. No variables, commas, units, or percent signs.
- If a percent is stated, make expr give the percent number, for example 100*(3/8).
- Set estimate to true only when the material calls that number a rough estimate, for example a Rule of 72 estimate.
- Do not calculate the result yourself and do not comment on whether it is right.
If there are no calculated numbers, return [].

MATERIAL:
${text}`,
  });
  if (!result.ok) throw new Error('number list incomplete');
  const wrong = [];
  let checked = 0;
  let unreadable = 0;
  for (const item of readJson(result.text)) {
    // A question such as "Which is better, A or B?" makes no claim, so it cannot be wrong.
    if (item.left !== undefined && /\?|\bwhich\b/i.test(String(item.quote))) continue;
    try {
      const r = compare(item);
      checked++;
      if (!r.ok) {
        const claim = item.left !== undefined;
        wrong.push({
          quote: String(item.quote),
          claim,
          correct: r.correct,
          expr: claim ? `${item.left} compared with ${item.right}` : String(item.expr),
        });
      }
    } catch { unreadable++; }
  }
  return { checked, unreadable, wrong };
}

async function correct(text, wrong) {
  const result = await callAnthropic({
    model: CHECK_MODEL,
    maxTokens: 4000,
    prompt: `A calculator found wrong numbers or wrong comparisons in the classroom material below. Correct them.

ERRORS:
${wrong.map((w, n) => `${n + 1}. "${w.quote}" is wrong. Calculator result for ${w.expr}: ${w.correct}.`).join('\n')}

First make sure each calculation matches the problem as written. If it does not, leave that number alone.
Also correct anything that depends on a changed number, such as a difference, a comparison, or a sentence that explains it. If a comparison is backwards, rewrite the sentence and any conclusion drawn from it.

Return ONLY a JSON array of edits: [{"find": "exact text copied from the material", "replace": "corrected text"}]
Each "find" must appear exactly once in the material, so include enough surrounding words. Change nothing else.

MATERIAL:
${text}`,
  });
  if (!result.ok) return text;
  let out = text;
  for (const e of readJson(result.text)) {
    if (typeof e.find === 'string' && typeof e.replace === 'string' && e.find && out.split(e.find).length === 2) {
      out = out.split(e.find).join(e.replace);
    }
  }
  return out;
}

// Returns { text, mathCheck }. mathCheck is null when there is nothing to calculate.
// startedAt keeps the whole request inside the 300 second limit.
export async function checkNumbers(text, startedAt) {
  if (!/\d\s*[=×÷*/^≈]|[=≈]\s*\$?\d|\$\s?\d|\d\s?%/.test(text)) return { text, mathCheck: null };
  const clean = (list) => list.map(({ quote, claim, correct: c }) => ({ quote, claim, correct: c }));
  let first;
  try {
    first = await audit(text);
  } catch (err) {
    console.error('Number check failed:', err.message);
    return { text, mathCheck: { status: 'unfinished', checked: 0, corrected: 0, wrong: [] } };
  }
  if (!first.checked && !first.unreadable) return { text, mathCheck: null };
  const base = { checked: first.checked, unreadable: first.unreadable, corrected: 0 };
  if (!first.wrong.length) return { text, mathCheck: { ...base, status: 'clean', wrong: [] } };
  if (Date.now() - startedAt > 190000) return { text, mathCheck: { ...base, status: 'wrong', wrong: clean(first.wrong) } };
  try {
    const fixed = await correct(text, first.wrong);
    const second = await audit(fixed);
    return {
      text: fixed,
      mathCheck: {
        checked: second.checked,
        unreadable: second.unreadable,
        corrected: Math.max(0, first.wrong.length - second.wrong.length),
        status: second.wrong.length ? 'wrong' : 'clean',
        wrong: clean(second.wrong),
      },
    };
  } catch (err) {
    console.error('Number correction failed:', err.message);
    return { text, mathCheck: { ...base, status: 'wrong', wrong: clean(first.wrong) } };
  }
}

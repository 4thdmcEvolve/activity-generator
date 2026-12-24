// Anthropic API helper
// © 2026 4THDMC | EVOLVE LLC. All Rights Reserved.
//
// Same file in Lesson Plan, Activity and Assignment Generator.
// To change models without a code edit, set CHECK_MODEL or WRITE_MODEL in Vercel.
// CHECK_EFFORT (low, medium or high) sets how long the checking model thinks.
// Higher is more careful but slower, and the whole request has 300 seconds.

export const CHECK_MODEL = process.env.CHECK_MODEL || 'claude-sonnet-5-6';
export const WRITE_MODEL = process.env.WRITE_MODEL || 'claude-haiku-5-5';

// If a newer model rejects a request, the older one finishes the job.
const BACKUP = { 'claude-sonnet-5-6': 'claude-sonnet-4-6', 'claude-haiku-5-5': 'claude-haiku-4-5-20251001' };

function buildBody({ model, maxTokens, prompt, useWebSearch }) {
  const body = { model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] };
  // Version 5 and later models think first, and that thinking counts toward max_tokens.
  if (/^claude-[a-z]+-[5-9]/.test(model)) {
    body.max_tokens = Math.ceil(maxTokens * 1.3) + 8000;
    body.thinking = { type: 'adaptive' };
    body.output_config = { effort: model === CHECK_MODEL ? process.env.CHECK_EFFORT || 'low' : 'medium' };
  }
  if (useWebSearch) {
    body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 8 }];
  }
  return body;
}

export const CHECK_FAILED = 'The accuracy check could not finish, so nothing was created and this did not count against your monthly total. Please try again in a minute.';
export const WRITE_FAILED = 'This one did not finish writing, so it did not count against your monthly total. Please try again.';

// ok is true only for a complete, non-empty answer. A cut-off answer is not ok.
export async function callAnthropic({ model, maxTokens, prompt, useWebSearch }) {
  for (let attempt = 0; ; attempt++) {
    let status = 0;
    let data = null;
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(buildBody({ model, maxTokens, prompt, useWebSearch })),
      });
      status = response.status;
      data = await response.json();
    } catch (err) {
      data = { error: { type: 'network', message: err.message } };
    }
    if (data?.error) {
      const retryable = status === 0 || status === 429 || status >= 500;
      if (retryable && attempt === 0) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      console.error('Anthropic call failed:', model, status, data.error.type, data.error.message);
      if ((status === 400 || status === 404) && BACKUP[model]) {
        return callAnthropic({ model: BACKUP[model], maxTokens, prompt, useWebSearch });
      }
      return { ok: false, text: '' };
    }
    const text = (data?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const complete = data?.stop_reason === 'end_turn' || data?.stop_reason === 'stop_sequence';
    if (!complete) console.error('Anthropic answer incomplete:', model, data?.stop_reason);
    return { ok: complete && text.trim().length > 0, text };
  }
}

// Math passes only when both answers are complete, at least one problem is
// marked CONFIRMED, and none is marked INCORRECT.
export function mathPassed(passA, passB) {
  if (!passA.ok || !passB.ok) return false;
  const results = passB.text.match(/result\W*(confirmed|incorrect)/gi) || [];
  const passed = results.length > 0 && !results.some((r) => /incorrect/i.test(r));
  if (!passed) console.warn('Math check disagreed:', passB.text.split('\n').filter((l) => /result/i.test(l)).join(' | ').slice(0, 800));
  return passed;
}

// Keep only the FACTUAL or COMPUTATIONAL lines of a claim list.
export function claimsOf(kind, list) {
  return list.split('\n').filter((l) => new RegExp('^\\W*' + kind + ':', 'i').test(l)).join('\n') || list;
}

// The fact checker sometimes thinks out loud before its report. Keep the report.
export function factReport(text) {
  const at = text.lastIndexOf('SUMMARY:');
  return (at >= 0 ? text.slice(at) : text).replace(/^\s*-{3,}\s*$/gm, '').replace(/\*/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

// Remove markdown and the writer's closing remarks about its own work.
export function cleanOutput(text) {
  return text
    .replace(/\n[^\n]*COMPLETION CONFIRMATION[\s\S]*$/i, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/\*\*|`/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .replace(/^TITLE:?\s*\n+/, '');
}

// Short version of the checks for the teacher: flagged facts, then problems and answers.
export function teacherNotes(facts, solved) {
  const parts = [];
  if (facts) parts.push('FACTS\n' + facts.replace(/^SUMMARY:\s*/, ''));
  const math = (solved || '').replace(/\*\*/g, '').split('\n').filter((l) => /^\s*(problem|answer):/i.test(l))
    .map((l) => l.trim() + (/^\s*answer/i.test(l) ? '\n' : '')).join('\n').trim();
  if (math) parts.push('MATH SOLVED BEFORE WRITING\n' + math);
  return parts.join('\n\n');
}

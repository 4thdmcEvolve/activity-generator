// Final read-through of the finished text
// © 2026 4THDMC | EVOLVE LLC. All Rights Reserved.
//
// Same file in Lesson Plan, Activity and Assignment Generator.
// The earlier checks cover claims and arithmetic before writing. This one reads
// what was actually written, the way a careful teacher would: answer keys that
// are wrong or arguable, sample answers that break their own instructions, and
// made-up data that contradicts the real thing (an "aluminum" block with the
// wrong density). It returns small edits. The number check runs after it.

import { callAnthropic, CHECK_MODEL } from './_anthropic.js';
import { checkNumbers } from './_mathcheck.js';

async function review(text) {
  const result = await callAnthropic({
    model: CHECK_MODEL,
    maxTokens: 3000,
    prompt: `You are a careful, experienced teacher proofreading classroom material before it goes to students. Find real mistakes only.

Look for:
- Answer key entries that are wrong, or that a knowledgeable teacher would reasonably dispute. This includes true/false and multiple choice items with no clearly correct option or more than one defensible option.
- Labels or explanations that misname what an example shows.
- Sample answers that do not meet the question's own requirements, such as a minimum length.
- Problems about a real, named material, place or thing whose given data contradicts its true value, or contradicts a value stated elsewhere in the material.
- Two parts of the material that contradict each other.
- Statements that are false.

Do NOT change style, tone, formatting, length, wording you merely dislike, or anything deliberately wrong that students are asked to find. Do not add content. If you are not sure something is wrong, leave it.

Fix each mistake with the smallest edit that makes the question AND its answer key right. When you change a number in a problem, also change every worked step, answer and conclusion that depends on it. When you change a question, change its answer key entry to match.

Return ONLY a JSON array, at most 12 edits, [] if nothing is wrong:
[{"find": "exact text copied from the material", "replace": "corrected text", "why": "a few plain words for the teacher"}]
Each "find" must appear exactly once in the material, so include enough surrounding words, and must stay within one line.

MATERIAL:
${text}`,
  });
  if (!result.ok) throw new Error('read-through incomplete');
  const a = result.text.indexOf('[');
  const b = result.text.lastIndexOf(']');
  if (a < 0 || b < a) throw new Error('no list');
  const edits = JSON.parse(result.text.slice(a, b + 1));
  let out = text;
  const why = [];
  for (const e of edits) {
    if (typeof e?.find !== 'string' || typeof e.replace !== 'string' || !e.find || e.find === e.replace) continue;
    if (out.split(e.find).length !== 2) throw new Error('an edit did not match');
    out = out.split(e.find).join(e.replace);
    if (e.why && !why.includes(e.why)) why.push(String(e.why));
  }
  // All edits or none: half of a fix can leave a question and its answer disagreeing.
  if (out.length < text.length * 0.7 || out.length > text.length * 1.3) throw new Error('edits too large');
  return { text: out, why };
}

// Returns { text, mathCheck, readNote }. readNote is for the teacher's check panel.
export async function finishText(draft, startedAt) {
  let text = draft;
  let readNote = 'FINAL READ-THROUGH\nDid not finish. Look over the answers before using with students.';
  if (Date.now() - startedAt < 170000) {
    try {
      // One more try if an edit could not be applied cleanly.
      const r = await review(draft).catch(() => review(draft));
      text = r.text;
      readNote = 'FINAL READ-THROUGH\n' + (r.why.length
        ? 'Corrected before you saw it:\n' + r.why.map((w) => '- ' + w).join('\n')
        : 'Nothing needed correcting.');
    } catch (err) {
      console.error('Read-through failed:', err.message);
    }
  }
  return { ...(await checkNumbers(text, startedAt)), readNote };
}

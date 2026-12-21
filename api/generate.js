// Activity Generator API proxy — universal classify, then verify, then generate
// © 2026 4THDMC | EVOLVE LLC. All Rights Reserved.
//
// SETUP IN VERCEL (Settings → Environment Variables):
//   ANTHROPIC_API_KEY = your rotated Anthropic API key
//   KV_REST_API_URL   = from Upstash dashboard
//   KV_REST_API_TOKEN = from Upstash dashboard
//
//
// ARCHITECTURE — source-aware pipeline:
//
// IF isFromLPG = true (teacher checked the LPG checkbox):
//   Content already verified upstream — skip all verification, generate directly.
//
// IF isFromLPG = false (default):
//   Full universal pipeline:
//   1. CLASSIFY: reads pasted lesson content, tags claims as FACTUAL or COMPUTATIONAL.
//   2. VERIFY: factual -> web search. Computational -> TWO method-diverse passes.
//   3. GENERATE: builds final activity using only pre-verified content.
//   4. CROSS-CHECK: mechanical numeric comparison against verified answers.

import { loadSubscriber, limitMessage, countGeneration } from './_subscriber.js';
import { callAnthropic, mathPassed, CHECK_MODEL, WRITE_MODEL, CHECK_FAILED, WRITE_FAILED } from './_anthropic.js';

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: { message: "Method not allowed" } });
  }

  const {
    toolkitPassword,
    mode,
    lessonContent,
    subject,
    grade,
    topic,
    extra,
    isFromLPG,
  } = req.body || {};

  // ── SUBSCRIBER VALIDATION VIA REDIS ───────────────────────────────────
  const sub = await loadSubscriber(toolkitPassword, 'ag');
  if (sub.error) {
    return res.status(sub.error.status).json({ error: { message: sub.error.message, code: sub.error.code } });
  }
  if (sub.remaining <= 0) {
    return res.status(429).json({ error: { message: limitMessage(sub), code: 'LIMIT_REACHED' } });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: { message: 'Server configuration error. Contact brandon@4thdmc.com.' } });
  }

  if (!topic || !topic.trim()) {
    return res.status(400).json({ error: { message: "Topic is required." } });
  }

  const safeMode = mode === "assignment" ? "assignment" : "activity";
  const lessonOrFields = lessonContent || `${subject || ""} / ${grade || ""} / ${topic}`;

  const modeInstructions = safeMode === "activity"
    ? `Build a CLASSROOM ACTIVITY students will DO during class. This means a structured task with clear steps, materials, timing, and student instructions. Not a worksheet of questions — an actual activity (game, station rotation, partner task, simulation, sorting exercise, etc.) that fits the lesson topic.`
    : `Build an ASSIGNMENT students will complete independently. This means specific tasks/questions/prompts with clear instructions.`;

  const outputFormat = `TITLE
One line title for this activity.

OVERVIEW
2-3 sentences: what this is, how long it takes, what students will do.

MATERIALS NEEDED
Short list.

INSTRUCTIONS
Numbered step-by-step instructions a teacher could hand to students or read aloud.

HOW TO KNOW IT WORKED
1-2 sentences: what successful completion looks like, tied to the lesson objectives.`;

  try {

    // ── PATH 1: TRUSTED SOURCE — LPG CHECKBOX CHECKED ───────────────────
    if (isFromLPG) {
      const genPrompt = `You are an expert teacher creating classroom materials. ${modeInstructions}

CRITICAL RULES:
- Use PLAIN TEXT only. No markdown, no asterisks, no hashtags.
- This content came from the 4THDMC Lesson Plan Generator and has already been verified. Use the content exactly as provided. Do not invent new facts, numbers, or examples beyond what is in the source material.
- Ground this specifically in the lesson content provided. Reference actual objectives, skills, or content from the lesson.
- Be concise but complete.

LESSON CONTENT (already verified — use as provided):
${lessonOrFields}

Extra direction from teacher: ${extra || "None"}

OUTPUT FORMAT — exactly these sections:
${outputFormat}`;

      const genResult = await callAnthropic({
        model: WRITE_MODEL,
        maxTokens: 4000,
        prompt: genPrompt,
      });

      if (!genResult.ok) return res.status(502).json({ error: { message: WRITE_FAILED } });

      const remaining = await countGeneration(sub);

      return res.status(200).json({
        text: genResult.text,
        verificationRan: false,
        verificationType: "trusted-source",
        computationalPassed: null,
        crossCheckFlag: null,
        verificationNotes: "Content sourced from the Lesson Plan Generator — verification was already completed when this lesson was originally generated.",
        remaining,
        limit: sub.limit,
      });
    }

    // ── PATH 2: FULL PIPELINE ────────────────────────────────────────────

    const classifyPrompt = `Read the lesson context below and identify every specific claim that could be checked for accuracy — regardless of subject area. This applies to ANY subject: literature, history, science, math, business, economics, civics, health, culinary arts, anything.

For each claim found, classify it as exactly one of:
- FACTUAL: a real-world claim that could be looked up (a historical event, a scientific fact, a named person, a business/economic principle, a civics fact, a statistic)
- COMPUTATIONAL: a claim that requires a calculation or formula to verify (math, a financial calculation, a scientific formula, a measurement conversion, statistics)

If there is nothing checkable (purely skills-based content like grammar rules, brainstorming, or open-ended discussion with no factual or numeric claims), say "NOTHING TO VERIFY."

LESSON CONTEXT:
${lessonOrFields}

Output format, one line per claim:
FACTUAL: [claim]
or
COMPUTATIONAL: [claim]
or just: NOTHING TO VERIFY`;

    const classifyResult = await callAnthropic({
      model: CHECK_MODEL,
      maxTokens: 1000,
      prompt: classifyPrompt,
    });

    if (!classifyResult.ok) return res.status(502).json({ error: { message: CHECK_FAILED } });
    const classification = classifyResult.text;
    const hasFactual = /FACTUAL:/i.test(classification);
    const hasComputational = /COMPUTATIONAL:/i.test(classification);

    let factualNotes = "";
    let computationalNotes = "";
    let computationalPassed = true;

    if (hasFactual) {
      const factCheckPrompt = `The following claims were identified in a lesson and need verification via web search.

Check EVERY claim, but report concisely: do NOT explain or describe claims that are simply confirmed accurate. Only give detail on claims that are INCORRECT or that need an important NUANCE a teacher should know before presenting it to students.

CLAIMS TO VERIFY:
${classification}

LESSON CONTEXT (for reference):
${lessonOrFields}

OUTPUT FORMAT — exactly this structure:
SUMMARY: [X] of [Y] claims confirmed accurate with no issues.

[Only include the section below if there is at least one flagged claim. If everything passed clean, end after the SUMMARY line and write nothing else.]

FLAGGED CLAIMS:
- [claim]: [INCORRECT or NUANCE] — [brief explanation and correction if needed]`;

      const factResult = await callAnthropic({
        model: CHECK_MODEL,
        maxTokens: 2500,
        prompt: factCheckPrompt,
        useWebSearch: true,
      });
      if (!factResult.ok) return res.status(502).json({ error: { message: CHECK_FAILED } });
      factualNotes = factResult.text;
    }

    if (hasComputational) {
      const solvePrompt = `Solve the computational content in this lesson, showing full step-by-step work for each.

CRITICAL: Do not work from a vague restatement of the topic. Go back to the LESSON CONTEXT below and find every SPECIFIC numeric scenario actually written in it. Solve each one using its EXACT original numbers.

COMPUTATIONAL CLAIMS IDENTIFIED:
${classification}

LESSON CONTEXT (the authoritative source for exact numbers):
${lessonOrFields}

For each individual numeric scenario, output EXACTLY these four lines, in this order, with no line ever left blank:
Problem: [restate it with its EXACT original numbers from the lesson]
Method used: [name the method]
Worked solution: [full steps]
Answer: [the final numeric/algebraic answer — this line is REQUIRED and must always contain the actual answer value, never left blank or cut short]`;

      const passA = await callAnthropic({
        model: CHECK_MODEL,
        maxTokens: 4000,
        prompt: solvePrompt,
      });

      const passAText = passA.ok ? passA.text : "";

      const verifyPrompt = `Below are solved problems with their answers. Independently verify each answer using a DIFFERENT method than was likely used to solve it originally.

Do not just re-check the same way — use a genuinely different verification approach for each problem. State clearly whether each answer is CONFIRMED or INCORRECT, and if incorrect, give the correct answer.

SOLVED PROBLEMS TO VERIFY:
${passAText}

For each problem, output:
Problem: [restate it]
Verification method used: [different from original method]
Verification work: [show it]
Result: CONFIRMED or INCORRECT (if incorrect, state the correct answer)`;

      const passB = await callAnthropic({
        model: CHECK_MODEL,
        maxTokens: 4000,
        prompt: verifyPrompt,
      });

      const passBText = passB.ok ? passB.text : "";
      computationalPassed = mathPassed(passA, passB);
      computationalNotes = computationalPassed
        ? `${passAText}\n\n--- Independently re-verified using a different method: ---\n${passBText}`
        : `Verification found a discrepancy and could not confirm all problems independently. Original work:\n${passAText}\n\nVerification attempt:\n${passBText}`;
    }

    let verificationBlock = "No specific claims requiring verification were detected in this content.";
    let usageRule = "Ground this specifically in the lesson content provided.";

    if (hasFactual && hasComputational) {
      verificationBlock = `FACTUAL CLAIMS — VERIFIED:\n${factualNotes}\n\nCOMPUTATIONAL CLAIMS — ${computationalPassed ? "VERIFIED (two independent methods agree)" : "COULD NOT BE FULLY VERIFIED"}:\n${computationalNotes}`;
      usageRule = computationalPassed
        ? "Use ONLY the facts confirmed above and the EXACT verified numbers/problems below — do not invent new factual claims or new numeric examples."
        : "Use ONLY the facts confirmed above. Computational examples could not be fully verified — use simpler examples or describe the process generically.";
    } else if (hasFactual) {
      verificationBlock = factualNotes;
      usageRule = "Use ONLY facts confirmed above. Do not state any specific factual claim that was not verified — write generically instead if unsure.";
    } else if (hasComputational) {
      verificationBlock = computationalNotes;
      usageRule = computationalPassed
        ? "The verification notes contain pre-checked problems confirmed correct by two independent methods. USE THESE EXACT NUMBERS — do not invent new numeric examples."
        : "Verification could not confirm the attempted examples. Use simpler, well-known numeric examples instead, or describe the process without specific unverified numbers.";
    }

    const genPrompt = `You are an expert teacher creating classroom materials. ${modeInstructions}

CRITICAL RULES:
- Use PLAIN TEXT only. No markdown, no asterisks, no hashtags.
- ${usageRule}
- Ground this specifically in the lesson content provided — do not write a generic activity that could apply to any topic. Reference the actual objectives, skills, or content from the lesson.
- Be concise but complete.

LESSON CONTEXT THE TEACHER PROVIDED:
${lessonContent || "None pasted — using manual fields below."}

MANUAL FIELDS:
Subject: ${subject || "Not specified"}
Grade: ${grade || "Not specified"}
Topic: ${topic}
Extra direction from teacher: ${extra || "None"}

VERIFICATION RESULTS:
${verificationBlock}

OUTPUT FORMAT — exactly these sections:
${outputFormat}`;

    const genResult = await callAnthropic({
      model: WRITE_MODEL,
      maxTokens: 4000,
      prompt: genPrompt,
    });

    if (!genResult.ok) return res.status(502).json({ error: { message: WRITE_FAILED } });

    let crossCheckFlag = null;
    if (hasComputational && computationalPassed) {
      const crossCheckPrompt = `Below is a VERIFIED set of correct numeric answers, and a GENERATED activity that was supposed to use only those exact verified numbers.

Compare every dollar amount, percentage, and numeric result in the GENERATED ACTIVITY against the VERIFIED ANSWERS. Check for mismatches, wrong scenario assignments, or internal inconsistencies.

VERIFIED ANSWERS:
${computationalNotes}

GENERATED ACTIVITY:
${genResult.text}

Output format:
If everything matches correctly: just write "ALL NUMBERS MATCH VERIFIED ANSWERS."
If there is a mismatch: write "MISMATCH FOUND:" followed by exactly what doesn't match and what the correct verified number should be.`;

      const crossCheck = await callAnthropic({
        model: CHECK_MODEL,
        maxTokens: 1000,
        prompt: crossCheckPrompt,
      });

      if (!crossCheck.ok) {
        crossCheckFlag = "The final number check did not finish.";
      } else if (/MISMATCH FOUND/i.test(crossCheck.text)) {
        crossCheckFlag = crossCheck.text;
      }
    }

    const remaining = await countGeneration(sub);

    const verificationType = hasFactual && hasComputational ? "both"
      : hasFactual ? "facts"
      : hasComputational ? "math"
      : "none";

    return res.status(200).json({
      text: genResult.text,
      verificationRan: hasFactual || hasComputational,
      verificationType,
      computationalPassed: hasComputational ? computationalPassed : null,
      crossCheckFlag,
      verificationNotes: verificationBlock,
      remaining,
      limit: sub.limit,
    });

  } catch (error) {
    return res.status(500).json({ error: { message: "Proxy error: " + error.message } });
  }
}

// Subscriber lookup and per-tool usage counting (Upstash Redis)
// © 2026 4THDMC | EVOLVE LLC. All Rights Reserved.
//
// Same file in Lesson Plan, Activity and Assignment Generator. The underscore
// in the name keeps Vercel from exposing it as a public endpoint.
//
// subscriber:<code>                 {"limit":10,"used":0,"resetAt":<ms>}  (you create this one)
// usage:<tool>:<code>:<resetAt>     a counter, created automatically
//
// "limit" is PER TOOL. The old "used" field is no longer read: all three tools
// shared it, so 10 generations covered all three instead of 10 each.

import { Redis } from '@upstash/redis';

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;
const fail = (status, message, code) => ({ error: { status, message, code } });

export async function loadSubscriber(rawCode, tool) {
  const code = String(rawCode || '').trim().toLowerCase();
  if (!code) return fail(401, 'Access code required.', 'AUTH_REQUIRED');

  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return fail(500, 'Server configuration error. Contact brandon@4thdmc.com.');

  try {
    const redis = new Redis({ url, token });
    const key = 'subscriber:' + code;
    let record = await redis.get(key);
    if (record === null || record === undefined) {
      return fail(401, 'Invalid or expired access code.', 'AUTH_REQUIRED');
    }
    if (typeof record === 'string') {
      try { record = JSON.parse(record); } catch { record = null; }
    }
    const limit = Number(record?.limit);
    if (!record || !Number.isFinite(limit)) {
      return fail(500, 'Account data error. Contact brandon@4thdmc.com.');
    }

    const now = Date.now();
    if (!(record.resetAt > now)) {
      record.used = 0;
      record.resetAt = now + MONTH_MS;
      await redis.set(key, JSON.stringify(record));
    }

    const usageKey = `usage:${tool}:${code}:${record.resetAt}`;
    const used = Number(await redis.get(usageKey)) || 0;
    return { redis, usageKey, limit, used, remaining: Math.max(0, limit - used), resetAt: record.resetAt };
  } catch (err) {
    console.error('Subscriber lookup failed:', err);
    return fail(500, 'Server error. Please try again.');
  }
}

export function limitMessage(sub) {
  const day = new Date(sub.resetAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
  return `You've used all ${sub.limit} generations for this tool this month. Your limit resets on ${day}.`;
}

// Call only after a successful generation. Returns what is left for this tool.
export async function countGeneration(sub) {
  try {
    const used = await sub.redis.incr(sub.usageKey);
    await sub.redis.expire(sub.usageKey, 60 * 60 * 24 * 40);
    return Math.max(0, sub.limit - used);
  } catch (err) {
    console.error('Failed to count usage:', err);
    return Math.max(0, sub.remaining - 1);
  }
}

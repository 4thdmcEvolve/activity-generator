// Activity Generator sign-in check. Subscriber setup notes are in _subscriber.js
// © 2026 4THDMC | EVOLVE LLC. All Rights Reserved.

import { loadSubscriber } from './_subscriber.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const sub = await loadSubscriber(req.body?.password, 'ag');
  if (sub.error) return res.status(sub.error.status).json({ error: sub.error.message });
  return res.status(200).json({ ok: true, remaining: sub.remaining, limit: sub.limit });
}

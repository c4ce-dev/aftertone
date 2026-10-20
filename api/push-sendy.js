function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
}

export default async function handler(req, res) {
  setCors(res);
  if (req.method === 'OPTIONS') return res.status(200).json({ ok: true });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const {
    subject,
    html,
    listSlug,
    fromName = '',
    fromEmail = '',
    replyTo = '',
  } = req.body || {};
  if (!subject || !html || !listSlug) {
    return res.status(400).json({ error: 'subject, html, and listSlug are required' });
  }

  const endpoint = process.env.SENDY_API_URL || '';
  const apiKey = process.env.SENDY_API_KEY || '';
  const defaultFromEmail = process.env.SENDY_DEFAULT_FROM_EMAIL || '';
  const defaultReplyTo = process.env.SENDY_DEFAULT_REPLY_TO || defaultFromEmail;
  const forceDryRun = String(process.env.SENDY_DRY_RUN || '').toLowerCase() === 'true';

  // Safe fallback: if credentials are missing (or explicitly dry-run), do not send.
  if (!endpoint || !apiKey || forceDryRun) {
    return res.status(200).json({
      ok: true,
      dryRun: true,
      platform: 'sendy',
      listSlug,
      message: 'Dry run (missing SENDY_API_URL/SENDY_API_KEY or SENDY_DRY_RUN=true)',
    });
  }

  try {
    const form = new URLSearchParams();
    form.set('api_key', apiKey);
    form.set('from_name', fromName || 'Campaign Team');
    form.set('from_email', fromEmail || defaultFromEmail);
    form.set('reply_to', replyTo || defaultReplyTo);
    form.set('subject', subject);
    form.set('plain_text', '');
    form.set('html_text', html);
    form.set('list_ids', listSlug);
    form.set('query_string', '');
    form.set('send_campaign', '0');

    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: form,
    });
    const text = await upstream.text();

    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: 'Sendy API request failed',
        message: text.slice(0, 500),
      });
    }

    return res.status(200).json({
      ok: true,
      dryRun: false,
      platform: 'sendy',
      listSlug,
      upstream: text.slice(0, 500),
    });
  } catch (error) {
    return res.status(500).json({ error: 'Sendy push failed', message: error.message });
  }
}


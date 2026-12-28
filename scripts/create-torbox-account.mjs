// scripts/create-torbox-account.mjs
import crypto from 'node:crypto';

const DB_URL = process.env.TORBOX_POOL_DB_URL?.trim()
  .replace(/\/+$/, '')
  .replace(/\/rest\/v1$/i, '');
const DB_KEY = process.env.TORBOX_POOL_DB_ADMIN_KEY?.trim();

if (!DB_URL || !DB_KEY) {
  console.error('Missing TORBOX_POOL_DB_URL or TORBOX_POOL_DB_ADMIN_KEY');
  process.exit(1);
}

const TORBOX_SUPABASE_REF = 'bejxfytknnkoegtteuzs';
const TORBOX_SUPABASE_AUTH = `https://${TORBOX_SUPABASE_REF}.supabase.co/auth/v1`;
const TORBOX_API = 'https://api.torbox.app/v1/api';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function randomChoice(arr) {
  return arr[crypto.randomInt(0, arr.length)];
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function generateUsername() {
  const words = [
    'amber', 'cedar', 'coral', 'delta', 'ember', 'flint', 'grove', 'haven',
    'ivory', 'lunar', 'maple', 'north', 'olive', 'pine', 'quartz', 'river',
    'slate', 'solar', 'stone', 'tidal', 'umbra', 'vale', 'willow', 'zephyr',
  ];
  const num = crypto.randomInt(1000, 9999);
  return `${randomChoice(words)}${randomChoice(words)}${num}`;
}

function generatePassword(length = 18) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*_-';
  const all = upper + lower + digits + symbols;

  const chars = [
    upper[crypto.randomInt(0, upper.length)],
    lower[crypto.randomInt(0, lower.length)],
    digits[crypto.randomInt(0, digits.length)],
    symbols[crypto.randomInt(0, symbols.length)],
  ];
  while (chars.length < length) {
    chars.push(all[crypto.randomInt(0, all.length)]);
  }
  return shuffle(chars).join('');
}

function extractVerifyLink(raw) {
  if (!raw) return null;
  const cleaned = String(raw)
    .replace(/=\r?\n/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/\\u0026/gi, '&');
  const match = cleaned.match(
    /https:\/\/(?:[^\s"'<>]*awstrack\.me\/L0\/[^\s"'<>]+|bejxfytknnkoegtteuzs\.supabase\.co\/auth\/v1\/verify[^\s"'<>]+)/i
  );
  return match ? match[0] : null;
}

function findSupabaseAnonJwt(text) {
  const matches = text.match(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g) ?? [];
  for (const jwt of matches) {
    try {
      const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
      if (payload.ref === TORBOX_SUPABASE_REF && payload.role === 'anon') return jwt;
    } catch {}
  }
  return null;
}

async function fetchTorBoxAnonKey() {
  const loginUrl = 'https://torbox.app/login';
  const html = await fetch(loginUrl, { headers: { 'User-Agent': UA } }).then((r) => r.text());
  const inlineKey = findSupabaseAnonJwt(html);
  if (inlineKey) return inlineKey;

  const scriptUrls = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)]
    .map((m) => new URL(m[1], loginUrl).href)
    .filter((u) => u.includes('torbox.app'));

  for (const url of scriptUrls) {
    const js = await fetch(url, { headers: { 'User-Agent': UA } }).then((r) => r.text()).catch(() => '');
    const key = findSupabaseAnonJwt(js);
    if (key) return key;
  }
  throw new Error('Could not extract public Supabase anon key from torbox.app/login');
}

async function getRunnerIp() {
  try {
    const res = await fetch('https://api.ipify.org?format=json');
    const data = await res.json();
    return data.ip ?? null;
  } catch {
    return null;
  }
}

async function dbInsertAccount(row) {
  const res = await fetch(`${DB_URL}/rest/v1/torbox_accounts`, {
    method: 'POST',
    headers: {
      apikey: DB_KEY,
      Authorization: `Bearer ${DB_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(row),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Supabase insert failed (${res.status}): ${JSON.stringify(data)}`);
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error('Supabase insert returned empty response');
  }
  return data[0];
}

// =========================================================================
// KEYLESS MULTI-PROVIDER MAILBOX ADAPTERS
// =========================================================================

// 1. GrabMail (grabmail.io, mixozia.com, linqmail.com)
async function createGrabMailMailbox() {
  const domainsRes = await fetch('https://grabmail.io/api/v1/domains', {
    headers: { Accept: 'application/json', 'User-Agent': UA },
  });
  if (!domainsRes.ok) throw new Error(`grabmail /domains HTTP ${domainsRes.status}`);

  const domainsJson = await domainsRes.json().catch(() => ({}));
  const publicDomains = Array.isArray(domainsJson.public) && domainsJson.public.length > 0
    ? domainsJson.public
    : ['grabmail.io', 'mixozia.com', 'linqmail.com'];

  const domain = randomChoice(publicDomains);
  const email = `${generateUsername()}@${domain}`;

  const probe = await fetch(
    `https://grabmail.io/api/v1/mailbox?address=${encodeURIComponent(email)}`,
    { headers: { Accept: 'application/json', 'User-Agent': UA } }
  );
  if (!probe.ok) throw new Error(`grabmail /mailbox probe HTTP ${probe.status}`);

  return {
    provider: `grabmail:${domain}`,
    email,
    async waitForVerifyLink(maxAttempts = 20, intervalMs = 3000) {
      for (let i = 1; i <= maxAttempts; i++) {
        await sleep(intervalMs);
        const listRes = await fetch(
          `https://grabmail.io/api/v1/mailbox?address=${encodeURIComponent(email)}`,
          { headers: { Accept: 'application/json', 'User-Agent': UA } }
        );
        if (!listRes.ok) continue;
        const list = await listRes.json().catch(() => ({}));
        const messages = list.messages ?? [];

        for (const msg of messages) {
          const msgRes = await fetch(
            `https://grabmail.io/api/v1/message/${encodeURIComponent(msg.id)}?mailbox=${encodeURIComponent(email)}`,
            { headers: { Accept: 'application/json', 'User-Agent': UA } }
          );
          if (!msgRes.ok) continue;
          const full = await msgRes.json().catch(() => ({}));
          const link = extractVerifyLink([full.html ?? '', full.text ?? '', full.body ?? ''].join('\n'));
          if (link) return link;
        }
      }
      throw new Error(`Timed out waiting for verification email on grabmail (${domain})`);
    },
  };
}

// 2. Guerrilla Mail (5 rotating domains)
async function createGuerrillaMailbox() {
  const apiUrl = 'https://api.guerrillamail.com/ajax.php';
  const initRes = await fetch(
    `${apiUrl}?f=get_email_address&ip=127.0.0.1&agent=Mozilla_5_0&lang=en`,
    { headers: { 'User-Agent': UA } }
  );
  if (!initRes.ok) throw new Error(`guerrillamail init HTTP ${initRes.status}`);

  const initData = await initRes.json().catch(() => ({}));
  if (!initData.email_addr || !initData.sid_token) {
    throw new Error(`guerrillamail invalid init response: ${JSON.stringify(initData)}`);
  }

  const setCookies = typeof initRes.headers.getSetCookie === 'function'
    ? initRes.headers.getSetCookie()
    : [initRes.headers.get('set-cookie')].filter(Boolean);
  const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');

  const localPart = initData.email_addr.split('@')[0];
  const aliasDomain = randomChoice([
    'sharklasers.com',
    'grr.la',
    'pokemail.net',
    'spam4.me',
    'guerrillamailblock.com',
  ]);
  const email = `${localPart}@${aliasDomain}`;
  const sidToken = initData.sid_token;

  return {
    provider: `guerrillamail:${aliasDomain}`,
    email,
    async waitForVerifyLink(maxAttempts = 20, intervalMs = 3000) {
      const headers = {
        'User-Agent': UA,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      };
      for (let i = 1; i <= maxAttempts; i++) {
        await sleep(intervalMs);
        const checkRes = await fetch(
          `${apiUrl}?f=check_email&seq=0&sid_token=${encodeURIComponent(sidToken)}`,
          { headers }
        );
        if (!checkRes.ok) continue;
        const checkData = await checkRes.json().catch(() => ({}));
        const list = checkData.list ?? [];

        for (const msg of list) {
          if (String(msg.mail_id) === '1' || /guerrillamail/i.test(msg.mail_from ?? '')) continue;

          const fetchRes = await fetch(
            `${apiUrl}?f=fetch_email&email_id=${encodeURIComponent(msg.mail_id)}&sid_token=${encodeURIComponent(sidToken)}`,
            { headers }
          );
          if (!fetchRes.ok) continue;
          const full = await fetchRes.json().catch(() => ({}));
          const link = extractVerifyLink(full.mail_body ?? '');
          if (link) return link;
        }
      }
      throw new Error(`Timed out waiting for verification email on guerrillamail (${aliasDomain})`);
    },
  };
}

// 3. mail.tm (fallback whenever domains are active)
async function createMailTmMailbox() {
  const baseUrl = 'https://api.mail.tm';
  const domainsResp = await fetch(`${baseUrl}/domains`, {
    headers: { Accept: 'application/ld+json, application/json', 'User-Agent': UA },
  });
  if (!domainsResp.ok) throw new Error(`mail.tm /domains HTTP ${domainsResp.status}`);

  const domainsJson = await domainsResp.json().catch(() => ({}));
  const rawList = Array.isArray(domainsJson) ? domainsJson : domainsJson['hydra:member'] ?? [];
  const activeDomains = rawList.filter((d) => d?.domain && d.isActive !== false);
  if (activeDomains.length === 0) throw new Error('mail.tm returned 0 active domains');

  const domain = randomChoice(activeDomains).domain;
  const email = `${generateUsername()}@${domain}`;
  const mailPassword = crypto.randomBytes(12).toString('hex');

  const createRes = await fetch(`${baseUrl}/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ address: email, password: mailPassword }),
  });
  const created = await createRes.json().catch(() => ({}));
  if (!createRes.ok) throw new Error(`mail.tm /accounts HTTP ${createRes.status}`);

  const resolvedAddress = created.address || email;
  let mailToken = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    await sleep(1500 * attempt);
    const tokenRes = await fetch(`${baseUrl}/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ address: resolvedAddress, password: mailPassword }),
    });
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (tokenRes.ok && tokenData.token) {
      mailToken = tokenData.token;
      break;
    }
  }
  if (!mailToken) throw new Error('mail.tm /token failed');

  return {
    provider: `mail.tm:${domain}`,
    email: resolvedAddress,
    async waitForVerifyLink(maxAttempts = 20, intervalMs = 3000) {
      const headers = { Authorization: `Bearer ${mailToken}`, 'User-Agent': UA };
      for (let i = 1; i <= maxAttempts; i++) {
        await sleep(intervalMs);
        const listRes = await fetch(`${baseUrl}/messages`, { headers });
        if (!listRes.ok) continue;
        const list = await listRes.json().catch(() => ({}));
        const messages = Array.isArray(list) ? list : list['hydra:member'] ?? [];

        for (const msg of messages) {
          const full = await fetch(`${baseUrl}/messages/${msg.id}`, { headers })
            .then((r) => r.json())
            .catch(() => null);
          if (!full) continue;
          const htmlParts = Array.isArray(full.html) ? full.html : [full.html ?? ''];
          const link = extractVerifyLink([...htmlParts, full.text ?? ''].join('\n'));
          if (link) return link;
        }
      }
      throw new Error('Timed out waiting for verification email on mail.tm');
    },
  };
}

async function createMailboxWithFallback() {
  const primary = shuffle([
    { name: 'grabmail', init: createGrabMailMailbox },
    { name: 'guerrillamail', init: createGuerrillaMailbox },
  ]);
  const providers = [...primary, { name: 'mail.tm', init: createMailTmMailbox }];

  const failures = [];
  for (const p of providers) {
    try {
      return await p.init();
    } catch (err) {
      console.warn(`Provider ${p.name} skipped: ${err.message}`);
      failures.push(`${p.name}: ${err.message}`);
    }
  }
  throw new Error(`All email providers failed -> ${failures.join(' | ')}`);
}

// =========================================================================
// MAIN FLOW
// =========================================================================
try {
  const runnerIp = await getRunnerIp();
  console.log(`Runner IP: ${runnerIp ?? 'unknown'}`);

  const anonKey = await fetchTorBoxAnonKey();
  const mailbox = await createMailboxWithFallback();
  const torboxPassword = generatePassword(18);
  console.log(`Inbox ready (${mailbox.provider}): ${mailbox.email}`);

  const signupRes = await fetch(`${TORBOX_SUPABASE_AUTH}/signup`, {
    method: 'POST',
    headers: { apikey: anonKey, 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ email: mailbox.email, password: torboxPassword }),
  });
  const signupData = await signupRes.json().catch(() => ({}));
  if (!signupRes.ok) {
    throw new Error(`TorBox signup failed (${signupRes.status}): ${JSON.stringify(signupData)}`);
  }

  console.log('Signup accepted. Waiting for verification email...');
  const verifyUrl = await mailbox.waitForVerifyLink();
  const verifyRes = await fetch(verifyUrl, {
    method: 'GET',
    redirect: 'follow',
    headers: { 'User-Agent': UA },
  });
  console.log(`Email verified (HTTP ${verifyRes.status})`);

  const loginRes = await fetch(`${TORBOX_SUPABASE_AUTH}/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: anonKey, 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ email: mailbox.email, password: torboxPassword }),
  }).then((r) => r.json());

  if (!loginRes.access_token) {
    throw new Error(`Post-verify login failed: ${JSON.stringify(loginRes)}`);
  }

  const meRes = await fetch(`${TORBOX_API}/user/me`, {
    headers: { Authorization: `Bearer ${loginRes.access_token}`, 'User-Agent': UA },
  }).then((r) => r.json());

  if (!meRes.success || !meRes.data?.id) {
    throw new Error(`TorBox /user/me failed: ${JSON.stringify(meRes)}`);
  }

  const expiresAt = Date.now() + ((loginRes.expires_in ?? 3600) - 180) * 1000;

  const inserted = await dbInsertAccount({
    email: mailbox.email,
    password: torboxPassword,
    torbox_user_id: meRes.data.id,
    torbox_auth_id: meRes.data.auth_id ?? null,
    access_token: loginRes.access_token,
    refresh_token: loginRes.refresh_token ?? null,
    token_expires_at: expiresAt,
    status: 'active',
    signup_method: 'supabase_direct',
    email_provider: mailbox.provider,
    runner_ip: runnerIp,
    last_error: null,
  });

  console.log(`Success! acc_no=${inserted.acc_no} | torbox_user_id=${meRes.data.id} | provider=${mailbox.provider} | email=${mailbox.email}`);
} catch (err) {
  console.error('Error:', err.message);
  process.exit(1);
}

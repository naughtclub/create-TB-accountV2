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

function generateUsername() {
  const words = [
    'amber', 'cedar', 'coral', 'delta', 'ember', 'flint', 'grove', 'haven',
    'ivory', 'lunar', 'maple', 'north', 'olive', 'pine', 'quartz', 'river',
    'slate', 'solar', 'stone', 'tidal', 'umbra', 'vale', 'willow', 'zephyr',
  ];
  const sep = randomChoice(['', '_', '.']);
  const num = crypto.randomInt(100, 9999);
  return `${randomChoice(words)}${sep}${randomChoice(words)}${num}`;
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
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

function extractVerifyLink(raw, { decodeQuotedPrintable = false } = {}) {
  if (!raw) return null;
  let cleaned = String(raw);
  if (decodeQuotedPrintable) {
    cleaned = cleaned
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  cleaned = cleaned.replace(/&amp;/g, '&');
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
  return data[0];
}

async function dbUpdateAccount(accNo, patch) {
  const res = await fetch(`${DB_URL}/rest/v1/torbox_accounts?acc_no=eq.${accNo}`, {
    method: 'PATCH',
    headers: {
      apikey: DB_KEY,
      Authorization: `Bearer ${DB_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Supabase update failed (${res.status}): ${JSON.stringify(data)}`);
  return data[0];
}

// =========================================================================
// MULTI-PROVIDER TEMP MAIL FALLBACKS
// =========================================================================

// Provider 1 & 2: mail.tm and mail.gw (identical Hydra REST API)
async function createHydraMailbox(providerName, baseUrl) {
  const domainsResp = await fetch(`${baseUrl}/domains`, {
    headers: { Accept: 'application/ld+json, application/json', 'User-Agent': UA },
  });
  if (!domainsResp.ok) {
    throw new Error(`${providerName} /domains HTTP ${domainsResp.status}`);
  }
  const domainsJson = await domainsResp.json().catch(() => ({}));
  const rawList = Array.isArray(domainsJson) ? domainsJson : domainsJson['hydra:member'] ?? [];
  const activeDomains = rawList.filter((d) => d?.domain && d.isActive !== false);
  if (activeDomains.length === 0) {
    throw new Error(`${providerName} returned 0 active domains`);
  }

  const domain = randomChoice(activeDomains).domain;
  const email = `${generateUsername()}@${domain}`;
  const mailPassword = crypto.randomBytes(12).toString('hex');

  const createRes = await fetch(`${baseUrl}/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ address: email, password: mailPassword }),
  });
  const created = await createRes.json().catch(() => ({}));
  if (!createRes.ok) {
    throw new Error(`${providerName} /accounts failed (${createRes.status}): ${JSON.stringify(created)}`);
  }

  const resolvedAddress = created.address || email;

  let mailToken = null;
  let lastErr = null;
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
    lastErr = tokenData;
  }

  if (!mailToken) {
    throw new Error(`${providerName} /token failed: ${JSON.stringify(lastErr)}`);
  }

  return {
    provider: providerName,
    email: resolvedAddress,
    async waitForVerifyLink(maxAttempts = 25, intervalMs = 3000) {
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
      throw new Error(`Timed out waiting for verification email on ${providerName}`);
    },
  };
}

// Provider 3: tempmail.lol v2 API
async function createTempMailLolMailbox() {
  const res = await fetch('https://api.tempmail.lol/v2/inbox/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.address || !data.token) {
    throw new Error(`tempmail.lol create failed (${res.status}): ${JSON.stringify(data)}`);
  }

  const { address, token } = data;

  return {
    provider: 'tempmail.lol',
    email: address,
    async waitForVerifyLink(maxAttempts = 25, intervalMs = 3000) {
      for (let i = 1; i <= maxAttempts; i++) {
        await sleep(intervalMs);
        const pollRes = await fetch(
          `https://api.tempmail.lol/v2/inbox?token=${encodeURIComponent(token)}`,
          { headers: { 'User-Agent': UA } }
        );
        if (!pollRes.ok) continue;
        const inbox = await pollRes.json().catch(() => ({}));
        const emails = inbox.emails ?? inbox.email ?? [];
        for (const msg of emails) {
          const link = extractVerifyLink([msg.html ?? '', msg.body ?? '', msg.text ?? ''].join('\n'));
          if (link) return link;
        }
      }
      throw new Error('Timed out waiting for verification email on tempmail.lol');
    },
  };
}

// Provider 4: maildrop.cc GraphQL API
async function createMaildropMailbox() {
  const endpoint = 'https://api.maildrop.cc/graphql';
  const gql = async (query, variables = {}) => {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ query, variables }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.errors) {
      throw new Error(`maildrop.cc GraphQL error (${res.status}): ${JSON.stringify(json.errors ?? json)}`);
    }
    return json.data;
  };

  // Health-check before signing up
  await gql('query { ping(message: "ok") }');

  const mailbox = generateUsername().replace(/[^a-z0-9_-]/gi, '').toLowerCase();
  const email = `${mailbox}@maildrop.cc`;

  return {
    provider: 'maildrop.cc',
    email,
    async waitForVerifyLink(maxAttempts = 25, intervalMs = 3000) {
      for (let i = 1; i <= maxAttempts; i++) {
        await sleep(intervalMs);
        const inboxData = await gql(
          'query ($mailbox: String!) { inbox(mailbox: $mailbox) { id } }',
          { mailbox }
        ).catch(() => null);
        const items = inboxData?.inbox ?? [];
        for (const item of items) {
          const msgData = await gql(
            'query ($mailbox: String!, $id: String!) { message(mailbox: $mailbox, id: $id) { html data } }',
            { mailbox, id: item.id }
          ).catch(() => null);
          const msg = msgData?.message;
          if (!msg) continue;
          const link =
            extractVerifyLink(msg.html) ||
            extractVerifyLink(msg.data, { decodeQuotedPrintable: true });
          if (link) return link;
        }
      }
      throw new Error('Timed out waiting for verification email on maildrop.cc');
    },
  };
}

async function createMailboxWithFallback() {
  const providers = [
    { name: 'mail.tm', init: () => createHydraMailbox('mail.tm', 'https://api.mail.tm') },
    { name: 'mail.gw', init: () => createHydraMailbox('mail.gw', 'https://api.mail.gw') },
    { name: 'tempmail.lol', init: () => createTempMailLolMailbox() },
    { name: 'maildrop.cc', init: () => createMaildropMailbox() },
  ];

  const failures = [];
  for (const p of providers) {
    try {
      const box = await p.init();
      return box;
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
let savedAccNo = null;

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

  const inserted = await dbInsertAccount({
    email: mailbox.email,
    password: torboxPassword,
    status: 'pending',
    signup_method: 'supabase_direct',
    email_provider: mailbox.provider,
    runner_ip: runnerIp,
  });
  savedAccNo = inserted.acc_no;
  console.log(`Saved pending row acc_no=${savedAccNo}. Waiting for verification email...`);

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

  await dbUpdateAccount(savedAccNo, {
    torbox_user_id: meRes.data.id,
    torbox_auth_id: meRes.data.auth_id ?? null,
    access_token: loginRes.access_token,
    refresh_token: loginRes.refresh_token ?? null,
    token_expires_at: expiresAt,
    status: 'active',
    last_error: null,
  });

  console.log(`Success! acc_no=${savedAccNo} | torbox_user_id=${meRes.data.id} | provider=${mailbox.provider} | email=${mailbox.email}`);
} catch (err) {
  console.error('Error:', err.message);
  if (savedAccNo) {
    await dbUpdateAccount(savedAccNo, { status: 'disabled', last_error: err.message }).catch(() => {});
  }
  process.exit(1);
}

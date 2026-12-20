import { ComprehendClient, DetectToxicContentCommand } from '@aws-sdk/client-comprehend';
import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';

const comprehend = new ComprehendClient({ region: 'us-west-2' });
const ses = new SESClient({ region: 'us-west-2' });
const secrets = new SecretsManagerClient({ region: 'us-west-2' });

const RECIPIENT = process.env.RECIPIENT_EMAIL || 'hopeandtruthministry@gmail.com';
const SENDER = process.env.SENDER_EMAIL || 'noreply@hopeandtruthministry.com';
const TOXICITY_THRESHOLD = parseFloat(process.env.TOXICITY_THRESHOLD || '0.75');
const RATE_LIMIT = parseInt(process.env.RATE_LIMIT_PER_HOUR || '2', 10);
// Link "score": strong signals (scheme/www/bbcode/anchor) weigh 2, bare domains 1.
// A single site mention (score 1) is allowed; any real link or 2+ domains is not.
const MAX_LINK_SCORE = parseInt(process.env.MAX_LINK_SCORE || '1', 10);
const MAX_MESSAGE_LENGTH = parseInt(process.env.MAX_MESSAGE_LENGTH || '5000', 10);
const MAX_EMAIL_LENGTH = 254; // RFC 5321 maximum
// A person needs at least a few seconds to fill in the form; bots post instantly.
const MIN_FILL_MS = parseInt(process.env.MIN_FILL_MS || '3000', 10);
// Secrets Manager secret (JSON) holding the Turnstile secret key. Unset disables the check.
const TURNSTILE_SECRET_ID = process.env.TURNSTILE_SECRET_ID || '';
const TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || 'cloudflare';
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

// Reject anything that isn't a single, whitespace-free address. The \s class
// excludes newlines/tabs, so this also blocks CRLF injection into SES fields.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// In-memory rate limit — per Lambda instance, sufficient for low-traffic ministry use
const ipRequests = new Map();

const ALLOWED_ORIGINS = new Set([
  'https://hopeandtruthministry.com',
  'https://www.hopeandtruthministry.com',
  'http://localhost:5173',
  'http://localhost:4173',
]);

function corsHeaders(event) {
  const origin = event.headers?.origin || event.headers?.Origin || '';
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.has(origin) ? origin : '',
    'Vary': 'Origin',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'POST,OPTIONS',
    'Content-Type': 'application/json',
  };
}

function checkRateLimit(ip) {
  const now = Date.now();
  const windowMs = 60 * 60 * 1000;
  const timestamps = (ipRequests.get(ip) || []).filter(t => now - t < windowMs);
  if (timestamps.length >= RATE_LIMIT) return false;
  timestamps.push(now);
  ipRequests.set(ip, timestamps);
  return true;
}

// Mentions of our own site and email addresses left as contact info are not
// promotional link spam, so strip them before scoring to avoid discarding
// genuine messages.
const OWN_DOMAIN_RE = /\b(?:www\.)?hopeandtruthministry\.com\b/gi;
const EMAIL_ADDR_RE = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi;

// Most contact spam is promotional links. Genuine prayer requests almost never
// contain URLs, so a link-heavy message is a strong spam signal.
function linkScore(text) {
  const cleaned = text.replace(OWN_DOMAIN_RE, ' ').replace(EMAIL_ADDR_RE, ' ');
  const strong = (cleaned.match(/https?:\/\/|www\.|\[url|<a\s+href/gi) || []).length;
  const bare = (
    cleaned.match(
      /\b[a-z0-9-]+\.(?:com|net|org|io|co|ru|cn|xyz|top|info|online|biz|shop|club|site|link|live|store)\b/gi
    ) || []
  ).length;
  return strong * 2 + bare;
}

// Clearly commercial phrases that do not appear in genuine ministry messages.
// Kept deliberately narrow to avoid flagging real prayer topics (debt, addiction…).
const SPAM_PHRASES = [
  /back\s?links?/i,
  /seo\s+(?:services?|expert|ranking|company|agency)/i,
  /(?:buy|cheap)\s+(?:viagra|cialis)/i,
  /\bviagra\b/i,
  /\bcialis\b/i,
  /\bcasino\b/i,
  /crypto\s?(?:currency|wallet|investment)/i,
  /binary\s+options?/i,
  /\bescort(?:s|\s+service)\b/i,
];

function looksLikeSpam(message) {
  if (linkScore(message) > MAX_LINK_SCORE) return true;
  return SPAM_PHRASES.some((re) => re.test(message));
}

async function isToxic(text) {
  try {
    const result = await comprehend.send(new DetectToxicContentCommand({
      TextSegments: [{ Text: text.slice(0, 4096) }],
      LanguageCode: 'en',
    }));
    const labels = result.ResultList?.[0]?.Labels || [];
    return labels.some(l => (l.Score || 0) > TOXICITY_THRESHOLD);
  } catch (err) {
    // On Comprehend error, let the message through rather than block genuine requests
    console.error('Comprehend error:', err.message);
    return false;
  }
}

// Cached per Lambda instance so Secrets Manager is read once, not on every submission.
let turnstileSecret;
async function getTurnstileSecret() {
  if (!turnstileSecret) {
    turnstileSecret = secrets
      .send(new GetSecretValueCommand({ SecretId: TURNSTILE_SECRET_ID }))
      .then((res) => JSON.parse(res.SecretString)[TURNSTILE_SECRET_KEY])
      .catch((err) => {
        turnstileSecret = undefined;
        throw err;
      });
  }
  return turnstileSecret;
}

// Returns 'pass', 'fail', or 'error' (verifier unreachable). On 'error' the
// message is still delivered, marked unverified, so an outage does not lose
// genuine prayer requests.
async function verifyTurnstile(token, ip) {
  try {
    const secret = await getTurnstileSecret();
    const form = new URLSearchParams({ secret, response: token });
    if (ip !== 'unknown') form.set('remoteip', ip);
    const res = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`siteverify HTTP ${res.status}`);
    const data = await res.json();
    return data.success ? 'pass' : 'fail';
  } catch (err) {
    console.error('Turnstile verify error:', err.message);
    return 'error';
  }
}

async function sendEmail(email, category, message, unverified = false) {
  await ses.send(new SendEmailCommand({
    Source: SENDER,
    Destination: { ToAddresses: [RECIPIENT] },
    ReplyToAddresses: [email],
    Message: {
      Subject: { Data: `${unverified ? '[Unverified] ' : ''}Contact Form: ${category}` },
      Body: { Text: { Data: `Category: ${category}\nFrom: ${email}\n\n${message}` } },
    },
  }));
}

const VALID_CATEGORIES = new Set([
  'Prayer Request',
  'General Question',
  'Feedback / Reflection',
  'Other',
]);

export const handler = async (event) => {
  const headers = corsHeaders(event);

  const method = event.requestContext?.http?.method || event.httpMethod || '';
  if (method === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }
  if (method !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  // Origin enforcement — browsers always send Origin on this cross-origin POST,
  // so a missing or unknown Origin means a script posting to the API directly.
  // The header is spoofable, so this is a first filter; Turnstile is the real one.
  const origin = event.headers?.origin || event.headers?.Origin || '';
  if (!ALLOWED_ORIGINS.has(origin)) {
    return { statusCode: 403, headers, body: JSON.stringify({ error: 'Forbidden' }) };
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }

  const { email, category, message, website, token, elapsedMs } = body;

  // Honeypot — bots fill in this hidden field, humans don't
  if (website) {
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
  }

  // Basic validation — length caps prevent oversized-payload amplification, and
  // EMAIL_RE rejects the newlines/whitespace that would otherwise reach SES.
  if (
    typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(email) ||
    !VALID_CATEGORIES.has(category) ||
    typeof message !== 'string' || !message.trim() || message.length > MAX_MESSAGE_LENGTH
  ) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Invalid input' }) };
  }

  const ip =
    event.requestContext?.http?.sourceIp ||
    event.requestContext?.identity?.sourceIp ||
    'unknown';

  // Fill time — silent discard
  if (typeof elapsedMs !== 'number' || elapsedMs < MIN_FILL_MS) {
    console.log(`Submitted too fast from ${ip}, discarding`);
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
  }

  // Bot verification — a visible error, so a person with an expired token can retry
  let unverified = false;
  if (TURNSTILE_SECRET_ID) {
    const verdict =
      typeof token === 'string' && token ? await verifyTurnstile(token, ip) : 'fail';
    if (verdict === 'fail') {
      console.log(`Verification failed from ${ip}`);
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'Verification failed' }) };
    }
    unverified = verdict === 'error';
  }

  // Rate limiting — silent discard
  if (!checkRateLimit(ip)) {
    console.log(`Rate limit exceeded for ${ip}`);
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
  }

  // Content spam heuristics (links + commercial phrases) — silent discard
  if (looksLikeSpam(message)) {
    console.log(`Spam content from ${ip}, discarding`);
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
  }

  // Toxicity check — silent discard
  if (await isToxic(message)) {
    console.log(`Toxic content from ${ip}, discarding`);
    return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
  }

  try {
    await sendEmail(email, category, message.trim(), unverified);
  } catch (err) {
    console.error('SES send error:', err.message);
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Failed to send' }) };
  }

  return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
};

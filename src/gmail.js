import { google } from "googleapis";
import { config } from "./config.js";
import { makeOAuthClient, hasStoredToken } from "./google-auth.js";

/**
 * Read-only Gmail client used to fetch the forwarded Extranet/PIN OTP codes.
 */
export function gmailClient() {
  if (!hasStoredToken()) {
    throw new Error(
      "No Gmail token found. Run `npm run auth` once to authorize Gmail."
    );
  }
  return google.gmail({ version: "v1", auth: makeOAuthClient() });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Pull a 6-digit-ish code out of a subject/body string.
 * booking.com uses 6-digit codes; we accept 4-8 to be safe.
 */
function extractCode(text) {
  if (!text) return null;
  const m = text.match(/\b(\d{4,8})\b/);
  return m ? m[1] : null;
}

function decodeBody(payload) {
  // Walk the MIME tree collecting text/plain + text/html bodies.
  let out = "";
  const walk = (part) => {
    if (!part) return;
    if (part.body?.data) {
      out += Buffer.from(part.body.data, "base64").toString("utf8") + "\n";
    }
    (part.parts || []).forEach(walk);
  };
  walk(payload);
  return out;
}

/**
 * Poll Gmail for the most recent OTP email and return the code.
 *
 * @param {Object}  opts
 * @param {number}  opts.sinceEpochSec  only consider mail received at/after this
 * @param {number}  [opts.timeoutMs=120000]
 * @param {number}  [opts.pollMs=4000]
 * @param {string}  [opts.userId="me"]
 * @returns {Promise<string>} the OTP code
 */
export async function waitForOtpCode({
  sinceEpochSec,
  timeoutMs = 120000,
  pollMs = 4000,
  userId = "me",
} = {}) {
  const gmail = gmailClient();
  const subjectQuery = config.otpSubjectKeywords
    .map((k) => `subject:"${k}"`)
    .join(" OR ");
  // `after:` is seconds since epoch. Subtract a small skew buffer.
  const after = Math.floor((sinceEpochSec ?? Date.now() / 1000) - 30);
  const q = `(${subjectQuery}) newer_than:1h after:${after}`;

  const deadline = Date.now() + timeoutMs;
  let lastSeen = null;

  while (Date.now() < deadline) {
    const list = await gmail.users.messages.list({ userId, q, maxResults: 5 });
    const messages = list.data.messages || [];

    for (const { id } of messages) {
      if (id === lastSeen) continue;
      const msg = await gmail.users.messages.get({
        userId,
        id,
        format: "full",
      });
      const headers = msg.data.payload?.headers || [];
      const subject =
        headers.find((h) => h.name.toLowerCase() === "subject")?.value || "";
      const internalSec = Number(msg.data.internalDate || 0) / 1000;
      if (internalSec < after) continue;

      const code =
        extractCode(subject) || extractCode(decodeBody(msg.data.payload));
      if (code) {
        return code;
      }
    }
    if (messages[0]) lastSeen = messages[0].id;
    await sleep(pollMs);
  }

  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for OTP email (query: ${q})`
  );
}

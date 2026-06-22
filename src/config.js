import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import path from "node:path";

dotenv.config();

export const __root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

export const config = {
  browserlessKey: required("BROWSERLESS_API_KEY"),
  oauthClientId: required("OAUTH_CLIENT_ID"),
  oauthClientSecret: required("OAUTH_CLIENT_SECRET"),

  // Browserless connection
  browserlessRegion: process.env.BROWSERLESS_REGION || "production-sfo",
  // Non-headless (headful) stealth browser with residential US proxy.
  headless: process.env.HEADLESS === "true", // default false => headful
  proxy: process.env.PROXY || "residential",
  proxyCountry: process.env.PROXY_COUNTRY || "us",
  solveCaptchas: process.env.SOLVE_CAPTCHAS !== "false", // default true

  // Flow data
  spreadsheet: path.join(__root, "booking_test_acc.xlsx"),
  phoneSuffix: process.env.PHONE_SUFFIX || "408",
  tokensDir: path.join(__root, "tokens"),
  gmailTokenPath: path.join(__root, "tokens", "gmail-token.json"),
  screenshotsDir: path.join(__root, "screenshots"),

  // Gmail OTP search
  otpSubjectKeywords: ["Extranet code", "Pin code"],
  otpMaxAgeMinutes: Number(process.env.OTP_MAX_AGE_MINUTES || 10),

  loginUrl: process.env.LOGIN_URL || "https://admin.booking.com/",

  // Persistent sessions: how long Browserless keeps a browser alive waiting for
  // the next reconnect (ms). Capped by plan (enterprise allows the most).
  keepAliveMs: Number(process.env.KEEPALIVE_MS || 5 * 60 * 1000),
  // How long the watch (liveURL) stream stays open (ms).
  liveUrlMs: Number(process.env.LIVE_URL_MS || 10 * 60 * 1000),

  // VCC harvesting: human-like pacing between card lookups (ms range) and the
  // Excel output file.
  vccMinDelayMs: Number(process.env.VCC_MIN_DELAY_MS || 5000),
  vccMaxDelayMs: Number(process.env.VCC_MAX_DELAY_MS || 12000),
  vccMaxCards: Number(process.env.VCC_MAX_CARDS || 0), // 0 = no limit
  vccOutputPath: path.join(__root, "vcc_output.xlsx"),
};

/**
 * Build the Browserless websocket endpoint with stealth, proxy and
 * captcha-solving query params.
 */
export function browserlessWsEndpoint() {
  const params = new URLSearchParams({ token: config.browserlessKey });

  if (config.proxy) {
    params.set("proxy", config.proxy);
    if (config.proxyCountry) params.set("proxyCountry", config.proxyCountry);
    params.set("proxySticky", "true");
  }
  if (config.solveCaptchas) params.set("solveCaptchas", "true");

  // headful via launch options
  params.set("launch", JSON.stringify({ headless: config.headless }));

  return `wss://${config.browserlessRegion}.browserless.io/chromium/stealth?${params.toString()}`;
}

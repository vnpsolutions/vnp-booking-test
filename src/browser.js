import fs from "node:fs";
import puppeteer from "puppeteer-core";
import { config, browserlessWsEndpoint } from "./config.js";

/**
 * Wrap a connected Browserless browser/page with helpers: captcha events, a
 * shareable liveURL, and keepAlive (reconnect) so the browser survives between
 * runs. Used by both fresh connections and reconnections.
 */
/**
 * Bind Browserless captcha events to a CDP session and return solve helpers.
 * Works for any page (main flow or a popped card-details tab).
 */
function bindCaptcha(cdp) {
  let captchaFound = false;
  const foundResolvers = [];
  cdp.on("Browserless.captchaFound", () => {
    captchaFound = true;
    foundResolvers.forEach((r) => r());
  });
  let autoSolvedResolve;
  const autoSolvedPromise = new Promise((r) => (autoSolvedResolve = r));
  cdp.on("Browserless.captchaAutoSolved", (p) =>
    autoSolvedResolve(p || { solved: true })
  );

  return {
    wasFound: () => captchaFound,
    waitForFound: (ms = 8000) =>
      new Promise((resolve) => {
        if (captchaFound) return resolve(true);
        const t = setTimeout(() => resolve(false), ms);
        foundResolvers.push(() => {
          clearTimeout(t);
          resolve(true);
        });
      }),
    solve: async () => cdp.send("Browserless.solveCaptcha"),
    autoSolvedPromise,
  };
}

/**
 * Instrument an arbitrary page (e.g. a popped card-details tab): captcha
 * handling + its own shareable live-watch URL.
 */
export async function attachCaptcha(page) {
  const cdp = await page.createCDPSession();
  const getLiveURL = async () => {
    try {
      const { liveURL } = await cdp.send("Browserless.liveURL", {
        timeout: config.liveUrlMs,
      });
      return liveURL;
    } catch (e) {
      console.warn("[browser] liveURL unavailable:", e.message);
      return null;
    }
  };
  return { cdp, captcha: bindCaptcha(cdp), getLiveURL };
}

function instrument(browser, page) {
  return page.createCDPSession().then((cdp) => {
    const captcha = bindCaptcha(cdp);

    /** Shareable, token-free URL to watch/interact with the live browser. */
    const getLiveURL = async () => {
      try {
        const { liveURL } = await cdp.send("Browserless.liveURL", {
          timeout: config.liveUrlMs,
        });
        return liveURL;
      } catch (e) {
        console.warn("[browser] liveURL unavailable:", e.message);
        return null;
      }
    };

    /**
     * Keep the browser alive server-side and return a reconnect endpoint.
     * MUST be followed by browser.disconnect() (never browser.close(), which
     * terminates the session). State (cookies/localStorage) is preserved.
     * @returns {Promise<string|null>} browserWSEndpoint to reconnect to
     */
    const keepAlive = async (timeout = config.keepAliveMs) => {
      const { error, browserWSEndpoint } = await cdp.send(
        "Browserless.reconnect",
        { timeout }
      );
      if (error) throw new Error(`reconnect failed: ${error}`);
      return browserWSEndpoint;
    };

    return { browser, page, cdp, captcha, getLiveURL, keepAlive };
  });
}

/**
 * Open a fresh stealth browser (residential proxy + captcha solving, headful).
 */
export async function connectFresh() {
  const endpoint = browserlessWsEndpoint();
  const browser = await puppeteer.connect({ browserWSEndpoint: endpoint });
  const page = (await browser.pages())[0] || (await browser.newPage());
  await page.setViewport({ width: 1366, height: 900 });
  return { fresh: true, ...(await instrument(browser, page)) };
}

/**
 * Reconnect to a previously kept-alive browser. Returns null if the session is
 * gone (timed out / closed) so the caller can fall back to a fresh login.
 * @param {string} browserWSEndpoint  endpoint from keepAlive()
 */
export async function reconnect(browserWSEndpoint) {
  // The reconnect endpoint needs our token appended.
  const url = new URL(browserWSEndpoint);
  if (!url.searchParams.has("token"))
    url.searchParams.set("token", config.browserlessKey);
  try {
    const browser = await puppeteer.connect({
      browserWSEndpoint: url.toString(),
    });
    const page = (await browser.pages())[0] || (await browser.newPage());
    await page.setViewport({ width: 1366, height: 900 });
    return { fresh: false, ...(await instrument(browser, page)) };
  } catch (e) {
    console.warn("[browser] reconnect failed:", e.message);
    return null;
  }
}

/** Save a screenshot for debugging; returns the path. */
export async function snap(page, name) {
  fs.mkdirSync(config.screenshotsDir, { recursive: true });
  const file = `${config.screenshotsDir}/${name}.png`;
  await page.screenshot({ path: file, fullPage: false }).catch(() => {});
  return file;
}

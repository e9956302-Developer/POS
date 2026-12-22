import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const landing = readFileSync(join(here, "../src/pages/LandingPage.jsx"), "utf8");
const login = readFileSync(join(here, "../src/pages/LoginPage.jsx"), "utf8");
const both = landing + "\n" + login;

test("headline is kept and the hero is a split with the counter demo", () => {
  assert.match(landing, /Poora Karobar, Ek Markaz/);
  assert.match(landing, /hero-split/);
  assert.match(landing, /hero-counter/);
  assert.match(landing, /Demo data/);
  // Counter demo section comes before the video section (promoted moment).
  assert.ok(landing.indexOf('id="pos-demo"') < landing.indexOf('id="video-tour"'));
});

test("unverified claims are absent", () => {
  const claims = [
    /Pakistan'?s #1/i,
    /500\+/,
    /trusted by/i,
    /testimonial/i,
    /bank-grade/i,
    /100%\s*(equity|partner)/i,
    /guarantee/i,
    /24\/7/,
    /\bVIP\b/,
    /485,900/,
    /1,248/,
    /18\.4%/,
    /outlets synced/i,
    /most popular/i,
    /free trial/i,
  ];
  for (const claim of claims) assert.doesNotMatch(landing, claim, String(claim));
});

test("pricing is contact-only with no figures or tiers", () => {
  const start = landing.indexOf('id="pricing"');
  const pricing = landing.slice(start, landing.indexOf("</section>", start));
  assert.match(pricing, /Contact us for a quote/);
  assert.doesNotMatch(pricing, /PKR|\d{1,3},\d{3}|tier|Starter|Professional Outlet|Enterprise Chain/i);
});

test("no emoji, gradient, glow or floating-badge slop in landing or login", () => {
  assert.doesNotMatch(both, /\p{Extended_Pictographic}/u);
  assert.doesNotMatch(both, /gradient|glow|blob|floating-badge|announcement-pill|glassmorph/i);
  assert.doesNotMatch(both, /[A-Za-z]!/);
});

test("login keeps the shared Day/Night switch and auth steps", () => {
  assert.match(login, /DayNightSwitch/);
  assert.match(login, /useDayNightTheme/);
  assert.match(login, /mfa_verify/);
  assert.match(login, /mfa_enroll/);
  assert.match(landing, /DayNightSwitch/);
});

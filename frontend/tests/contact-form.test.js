import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const landing = readFileSync(join(here, "../src/pages/LandingPage.jsx"), "utf8");
const css = readFileSync(join(here, "../src/styles.css"), "utf8");
const api = readFileSync(join(here, "../src/api.js"), "utf8");
const app = readFileSync(join(here, "../src/App.jsx"), "utf8");
const inbox = readFileSync(join(here, "../src/pages/TopContactMessagesPage.jsx"), "utf8");

test("contact section after pricing, menu link, centre heading/subtext", () => {
  assert.match(landing, /\["#contact", "Contact"\]/);
  assert.match(landing, /id="contact"/);
  assert.ok(landing.indexOf('id="pricing"') < landing.indexOf('id="contact"'));
  assert.ok(landing.indexOf('id="contact"') < landing.indexOf('id="faq"'));
  assert.match(landing, /<h2 className="section-title">Contact us<\/h2>/);
  assert.match(landing, /Demo, information or complaint — send us a message\./);
});

test("contact form fields, types, honeypot, validation, success", () => {
  for (const label of ["Name", "Mobile / WhatsApp", "Business name", "City", "I want", "Message", "Send message"]) {
    assert.ok(landing.includes(label), label);
  }
  for (const [value, label] of [
    ["demo", "Book a demo"],
    ["information", "Information"],
    ["complaint", "Complaint"],
    ["pricing", "Pricing / multi-branch"],
    ["other", "Other"],
  ]) {
    assert.match(landing, new RegExp(`\\["${value}", "${label.replace("/", "\\/")}"\\]`));
  }
  assert.match(landing, /contact-honeypot/);
  assert.match(landing, /name="website"/);
  assert.match(landing, /tabIndex=\{-1\}/);
  assert.match(landing, /Please enter a valid mobile \/ WhatsApp number \(03XX-XXXXXXX\)\./);
  assert.match(landing, /api\.submitContactMessage/);
  assert.match(landing, /role="status"/);
  assert.match(landing, /role="alert"/);
  assert.match(api, /submitContactMessage: \(payload\) => request\("\/contact"/);
});

test("contact styles flat, no gradient or blur, mobile stacks", () => {
  const contactCss = css.slice(css.indexOf("Contact form (owner-approved"));
  assert.match(contactCss, /\.landing-compact \.contact-form\{max-width:35rem;margin:0 auto/);
  assert.match(contactCss, /\.landing-compact \.contact-honeypot\{position:absolute;left:-9999px/);
  assert.match(contactCss, /@media \(max-width:40rem\)\{\.landing-compact \.contact-form-row\{grid-template-columns:minmax\(0,1fr\)\}\}/);
  assert.doesNotMatch(contactCss, /gradient|blur\(/);
});

test("top admin contact messages tab, inbox list/view/status/delete/search-filter", () => {
  assert.match(app, /top_contact_messages", label: "Contact Messages"/);
  assert.match(app, /TopContactMessagesPage/);
  assert.match(api, /topContactMessages:/);
  assert.match(api, /topUpdateContactMessageStatus:/);
  assert.match(api, /topDeleteContactMessage:/);
  for (const text of ["All types", "All statuses", "Book a demo", "Complaint", "New", "Read", "Replied", "Closed", "View", "Delete", "No contact messages found."]) {
    assert.ok(inbox.includes(text), text);
  }
  assert.match(inbox, /api\.topContactMessages/);
  assert.match(inbox, /api\.topUpdateContactMessageStatus\(row\.id, "read"\)/);
});

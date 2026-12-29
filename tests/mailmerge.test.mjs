// Runs the real MailMerge.gs against stand-ins for Google's services. Nothing is sent.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("../plugins/mail-merge/skills/mail-merge/templates/MailMerge.gs", import.meta.url), "utf8");
const GOOD = {
  basis: "consent", subject: "News for {{Name}}", body: "Hi {{Name}},\n\nHello.", senderName: "Sam at Example Ltd",
  replyTo: "sam@example.com", businessDetails: "Example Ltd, 1 High Street", testAddress: "me@example.com",
};

function world({ people, optOuts = [["Email"]], settings = {}, quota = 100, send, header = ["Email", "Name", "Status"] } = {}) {
  const w = { rows: [header, ...people.map((p) => [...p])], sent: [], alerts: [], prompts: [], typed: undefined, clock: 0, quota, props: {}, locked: false, pdf: "v1" };
  const sheet = (rows) => ({
    getDataRange: () => ({ getDisplayValues: () => rows.map((r) => r.map(String)) }),
    getRange: (r, c) => ({ setValue: (v) => { rows[r - 1][c - 1] = v; } }),
  });
  const ui = {
    alert: (t) => w.alerts.push(t),
    prompt: (title, text) => { w.prompts.push(`${title}\n${text}`); w.onPrompt?.(); return { getSelectedButton: () => "OK", getResponseText: () => w.typed ?? /^Send to (\d+)/.exec(title)[1] }; },
    ButtonSet: { OK_CANCEL: 1 }, Button: { OK: "OK" },
  };
  const context = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => ({ Recipients: sheet(w.rows), "Opt-outs": optOuts && sheet(optOuts) })[n] ?? null }), getUi: () => ui, flush: () => {} },
    MailApp: { getRemainingDailyQuota: () => w.quota, sendEmail: (m) => { send?.(m, w); w.sent.push(m); } },
    PropertiesService: { getDocumentProperties: () => ({ getProperty: (k) => w.props[k] ?? null, setProperty: (k, v) => { w.props[k] = v; } }) },
    LockService: { getDocumentLock: () => ({ tryLock: () => !w.locked, releaseLock: () => {} }) },
    Utilities: { DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 }, computeDigest: (_, v) => createHash("sha256").update(v).digest(), base64Encode: (b) => Buffer.from(b).toString("base64") },
    DriveApp: { getFileById: () => ({ getBlob: () => ({ getContentType: () => w.type ?? "application/pdf", getBytes: () => w.pdf }) }) },
    Date: class extends Date { static now() { return w.clock; } },
  };
  vm.createContext(context);
  vm.runInContext(SOURCE, context);
  Object.assign(context.SETTINGS, GOOD, settings);
  w.settings = context.SETTINGS;
  w.run = (name) => { vm.runInContext("attachmentCache_ = null", context); context[name](); return w.alerts.at(-1); };
  w.go = () => { w.run("sendTest"); w.sent.length = 0; return w.run("sendToEveryone"); };
  w.to = () => w.sent.map((m) => m.to);
  return w;
}
const three = () => [["a@x.com", "Ann", ""], ["b@x.com", "", ""], ["c@x.com", "Cy", ""]];

test("check sends nothing and shows the first email in full", () => {
  const w = world({ people: three() });
  const text = w.run("checkMerge");
  assert.match(text, /^3 to send/);
  assert.match(text, /News for Ann[\s\S]*Reply with STOP[\s\S]*Example Ltd, 1 High Street/);
  assert.equal(w.sent.length, 0);
});

test("sends one each, with the opt-out line and business details in both versions", () => {
  const w = world({ people: three() });
  assert.match(w.go(), /^3 sent, 0 failed, 0 still to go/);
  assert.deepEqual(w.to(), ["a@x.com", "b@x.com", "c@x.com"]);
  assert.equal(w.sent[1].subject, "News for there");
  for (const m of w.sent) for (const part of [m.body, m.htmlBody]) assert.match(part, /Reply with STOP[\s\S]*Example Ltd/);
  assert.ok(w.rows.slice(1).every((r) => /^SENT /.test(r[2])));
});

test("running it again sends nothing", () => {
  const w = world({ people: three() });
  w.go();
  assert.match(w.run("sendToEveryone"), /Nobody left to send to/);
  assert.equal(w.sent.length, 3);
});

test("leaves out opt-outs, duplicates, bad addresses, and people already dealt with further down", () => {
  const w = world({
    people: [["A@x.com", "", ""], ["a@X.com", "", ""], ["stop@x.com", "", ""], ["any@gone.example", "", ""], ["a@x.com,b@x.com", "", ""], ["z@x.com", "", ""], ["z@x.com", "", "SENT 2026"]],
    optOuts: [["Email"], ["STOP@x.com "], ["@gone.example"]],
  });
  w.go();
  assert.deepEqual(w.to(), ["A@x.com"]);
});

test("needs a test of exactly this message, attachment included", () => {
  const w = world({ people: three(), settings: { attachmentId: "pdf" } });
  assert.match(w.run("sendToEveryone"), /Send yourself a test first/);
  w.run("sendTest");
  assert.equal(w.sent[0].to, "me@example.com");
  assert.equal(w.sent[0].attachments.length, 1);
  w.pdf = "v2";
  assert.match(w.run("sendToEveryone"), /The message has changed/);
  w.pdf = "v1";
  w.settings.body += "!";
  assert.match(w.run("sendToEveryone"), /The message has changed/);
  assert.equal(w.sent.length, 1);
  assert.equal(w.prompts.length, 0);
});

test("sends nothing unless the right number is typed", () => {
  const w = world({ people: three() });
  for (const typed of ["", "yes", "2", "33"]) { w.typed = typed; assert.equal(w.go(), "Nothing sent."); }
  assert.equal(w.sent.length, 0);
});

test("a crash halfway leaves that person marked, and they are never retried", () => {
  const w = world({ people: three() });
  w.run("sendTest");
  w.sent.length = 0;
  // Google killing the script can't be caught, so look at the sheet at the moment of sending.
  const w2 = world({ people: three(), send: (m, s) => { if (m.to === "a@x.com") assert.match(s.rows[1][2], /^SENDING /); } });
  assert.match(w2.go(), /^3 sent/);
  w.rows[1][2] = "SENDING 2026-12-29";
  assert.match(w.run("sendToEveryone"), /^2 sent/);
  assert.deepEqual(w.to(), ["b@x.com", "c@x.com"]);
  assert.match(w.prompts.at(-1), /1 waiting for you to check/);
});

test("stops at Google's daily limit and carries on the next day", () => {
  const w = world({ people: three() });
  w.run("sendTest");
  w.sent.length = 0;
  w.quota = 2;
  assert.match(w.run("sendToEveryone"), /^2 sent, 0 failed, 1 still to go. That's today's limit/);
  w.quota = 100;
  assert.match(w.run("sendToEveryone"), /^1 sent/);
  assert.deepEqual(w.to(), ["a@x.com", "b@x.com", "c@x.com"]);
});

test("stops tidily before Google's time limit, even if the box was left open", () => {
  const w = world({ people: three() });
  w.run("sendTest");
  w.sent.length = 0;
  w.onPrompt = () => { w.clock += 5 * 60 * 1000; };
  assert.match(w.run("sendToEveryone"), /^0 sent, 0 failed, 3 still to go. Out of time/);
  assert.equal(w.rows[1][2], "");
});

test("records failures, doesn't retry them, and gives up after three in a row", () => {
  const people = ["a", "b", "c", "d", "e"].map((n) => [`${n}@x.com`, "", ""]);
  const w = world({ people, send: (m) => { if (m.to !== "me@example.com") throw new Error("Service down"); } });
  assert.match(w.go(), /^0 sent, 3 failed, 2 still to go. Stopped after 3 failures/);
  assert.match(w.rows[1][2], /^FAILED Service down/);
  assert.equal(w.rows[4][2], "");
});

test("a name can't become markup or a second heading line", () => {
  const w = world({ people: [["a@x.com", '<img src=x onerror="x">', ""], ["b@x.com", "Sam\r\nBcc: z@x.com", ""]] });
  w.go();
  assert.ok(!w.sent[0].htmlBody.includes("<img"));
  assert.ok(!/[\r\n]/.test(w.sent[1].subject));
});

test("fills other columns, and skips anyone missing one the message needs", () => {
  const w = world({ header: ["Email", "Name", "Shop", "Status"], people: [["a@x.com", "Ann", "$& Bath", ""], ["b@x.com", "Bo", "", ""]], settings: { body: "Hi {{ name }} at {{Shop}}" } });
  w.go();
  assert.deepEqual(w.to(), ["a@x.com"]);
  assert.match(w.sent[0].body, /^Hi Ann at \$& Bath\n/);
});

test("refuses to start when something is missing", () => {
  const says = (o, pattern) => { const w = world({ people: three(), ...o }); assert.match(w.run("sendTest"), pattern); assert.equal(w.sent.length, 0); };
  says({ settings: { basis: "" } }, /Set "basis"/);
  says({ settings: { optOutLine: " " } }, /optOutLine/);
  says({ settings: { businessDetails: "" } }, /businessDetails/);
  says({ settings: { replyTo: "nobody" } }, /replyTo/);
  says({ settings: { body: "Hi {{Nmae}}" } }, /\{\{nmae\}\}/);
  says({ optOuts: null }, /Opt-outs/);
  says({ header: ["Email", "Name", "Note"] }, /Email and Status/);
});

test("won't run two sends at once, or attach something that isn't a PDF", () => {
  const w = world({ people: three(), settings: { attachmentId: "x" } });
  w.locked = true;
  assert.match(w.run("sendToEveryone"), /already running/);
  w.type = "text/html";
  assert.match(w.run("sendTest"), /must be a PDF/);
});

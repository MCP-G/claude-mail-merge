/**
 * Mail merge from a Google Sheet, one email per person.
 *
 * Tabs it needs:
 *   Recipients   Email, Name, any other columns you want to use, Status
 *   Opt-outs     one address (or @domain) per row, in column A
 *
 * How to use it: the "Mail merge" menu, from top to bottom. Check, then test, then send.
 *
 * @OnlyCurrentDoc
 */

var SETTINGS = {
  // Why you're allowed to email these people. One of:
  //   'consent'             they said yes to marketing emails from you
  //   'existing-customers'  they bought (or asked about) something similar, and could opt out at the time
  //   'companies'           every address is at a limited company, LLP or public body
  //   'service-message'     no marketing in it at all, e.g. a change to an order or account they have with you
  basis: '',

  subject: '',

  // Plain text. {{Name}} and any other column heading in double curly brackets are filled in per person.
  body: '',

  nameFallback: 'there',          // used for {{Name}} when a row has no name
  senderName: '',                 // the name people see, e.g. 'Sam at Example Ltd'
  replyTo: '',                    // where replies and opt-outs go. Someone must read it.
  businessDetails: '',            // who you are and how to reach you: business name and address
  testAddress: '',                // where the test goes: your own address

  optOutLine: "Don't want these emails? Reply with STOP and we won't send you any more.",

  attachmentId: ''                // optional: the id of a PDF in your Drive
};

var BASES = ['consent', 'existing-customers', 'companies', 'service-message'];
var EMAIL = /^[A-Za-z0-9_][A-Za-z0-9._%+'-]*@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;
var STOP_AFTER_MS = 4.5 * 60 * 1000;  // Google ends a script at 6 minutes, so stop tidily before that
var MAX_FAILURES_IN_A_ROW = 3;

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Mail merge')
    .addItem('1. Check (sends nothing)', 'checkMerge')
    .addItem('2. Send me a test', 'sendTest')
    .addItem('3. Send to everyone', 'sendToEveryone')
    .addToUi();
}

/** Step 1: checks everything, and shows the first email. Sends nothing. */
function checkMerge() {
  report_(function () {
    var plan = plan_();
    var text = plan.toSend.length + ' to send.\n' + skippedText_(plan) +
      'Google will let you send ' + MailApp.getRemainingDailyQuota() + ' more today.\n\n';
    if (!plan.toSend.length) return text + 'Nobody to send to.';
    var first = message_(plan.toSend[0]);
    return text + 'The first one, to ' + first.to + ':\n\n' + first.subject + '\n\n' + first.body;
  });
}

/** Step 2: sends the first person's email to you instead, and remembers exactly what you were shown. */
function sendTest() {
  report_(function () {
    var plan = plan_();
    if (!plan.toSend.length) return 'Nobody to send to.';
    var test = message_(plan.toSend[0]);
    test.to = SETTINGS.testAddress;
    test.subject = '[TEST] ' + test.subject;
    MailApp.sendEmail(test);
    PropertiesService.getDocumentProperties().setProperty('tested', fingerprint_());
    return 'Test sent to ' + SETTINGS.testAddress + '. Read every word, open the attachment if there is one, then use step 3.';
  });
}

/** Step 3: sends for real, after you type the number of people. Safe to run again: nobody gets it twice. */
function sendToEveryone() {
  report_(function () {
    var started = Date.now();
    var lock = LockService.getDocumentLock();
    if (!lock.tryLock(1000)) throw new Error('A send is already running. Wait for it to finish.');
    try {
      var plan = plan_();
      if (PropertiesService.getDocumentProperties().getProperty('tested') !== fingerprint_()) {
        throw new Error('Send yourself a test first (step 2). The message has changed since the last one, or there has never been one.');
      }
      if (!plan.toSend.length) return 'Nobody left to send to.\n' + skippedText_(plan);

      var ui = SpreadsheetApp.getUi();
      var answer = ui.prompt('Send to ' + plan.toSend.length + ' people?',
        'Subject: ' + SETTINGS.subject + '\n' + skippedText_(plan) + '\nType ' + plan.toSend.length + ' to send. This can\'t be undone.',
        ui.ButtonSet.OK_CANCEL);
      if (answer.getSelectedButton() !== ui.Button.OK || answer.getResponseText().trim() !== String(plan.toSend.length)) {
        return 'Nothing sent.';
      }
      return send_(plan, started);
    } finally {
      lock.releaseLock();
    }
  });
}

function send_(plan, started) {
  var sent = 0, failed = 0, inARow = 0, why = '';
  var allowed = MailApp.getRemainingDailyQuota();
  for (var i = 0; i < plan.toSend.length; i++) {
    if (sent + failed >= allowed) { why = "That's today's limit from Google. Run step 3 again tomorrow."; break; }
    if (Date.now() - started > STOP_AFTER_MS) { why = 'Out of time for one run. Run step 3 again to carry on.'; break; }
    if (inARow >= MAX_FAILURES_IN_A_ROW) { why = 'Stopped after ' + inARow + ' failures in a row. Read the Status column before you try again.'; break; }
    var row = plan.toSend[i];
    var status = plan.sheet.getRange(row.number, plan.statusColumn);
    // Marked and saved BEFORE sending. If the script dies halfway, this row stays SENDING and is never
    // retried by itself: it may have gone, so a person looks in the Sent folder.
    status.setValue('SENDING ' + new Date().toISOString());
    SpreadsheetApp.flush();
    var error = '';
    try {
      MailApp.sendEmail(message_(row));
    } catch (e) {
      error = String(e.message || e).slice(0, 200);
    }
    status.setValue(error ? 'FAILED ' + error : 'SENT ' + new Date().toISOString());
    SpreadsheetApp.flush();
    if (error) { failed++; inARow++; } else { sent++; inARow = 0; }
  }
  return sent + ' sent, ' + failed + ' failed, ' + (plan.toSend.length - sent - failed) + ' still to go. ' + why;
}

/** Reads both tabs and works out who gets the email. Throws, in plain English, if anything is missing. */
function plan_() {
  checkSettings_();
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName('Recipients');
  var optOutSheet = book.getSheetByName('Opt-outs');
  if (!sheet) throw new Error('There is no tab called Recipients.');
  if (!optOutSheet) throw new Error('There is no tab called Opt-outs. Add one, even if it is empty.');

  var optedOut = {};
  optOutSheet.getDataRange().getDisplayValues().forEach(function (r) { optedOut[r[0].trim().toLowerCase()] = true; });

  var rows = sheet.getDataRange().getDisplayValues();
  var header = rows[0].map(function (h) { return h.trim().toLowerCase(); });
  header.forEach(function (h, i) {
    if (h && header.indexOf(h) !== i) throw new Error('Two columns are called "' + h + '".');
  });
  var emailAt = header.indexOf('email');
  var statusAt = header.indexOf('status');
  if (emailAt < 0 || statusAt < 0) throw new Error('The Recipients tab needs columns called Email and Status.');
  placeholders_().forEach(function (p) {
    if (header.indexOf(p) < 0) throw new Error('The message uses {{' + p + '}}, but there is no column with that name.');
  });

  var plan = { sheet: sheet, statusColumn: statusAt + 1, toSend: [], skipped: {} };
  var seen = {};
  var skip = function (reason) { plan.skipped[reason] = (plan.skipped[reason] || 0) + 1; };
  // First pass: anyone already dealt with counts as seen, wherever they are in the list.
  for (var i = 1; i < rows.length; i++) if (rows[i][statusAt].trim()) seen[rows[i][emailAt].trim().toLowerCase()] = true;
  for (var n = 1; n < rows.length; n++) {
    var email = rows[n][emailAt].trim();
    var key = email.toLowerCase();
    var status = rows[n][statusAt].trim();
    if (!email && !status) continue;
    var fields = {};
    header.forEach(function (h, c) { fields[h] = rows[n][c].trim(); });
    if (header.indexOf('name') >= 0 && !fields.name) fields.name = SETTINGS.nameFallback;
    if (status) skip(/^SENT /.test(status) ? 'already sent' : 'waiting for you to check their Status');
    else if (optedOut[key] || optedOut['@' + key.split('@').pop()]) skip('opted out');
    else if (!EMAIL.test(email)) skip('not a valid address');
    else if (seen[key]) skip('duplicate');
    else if (placeholders_().some(function (p) { return !fields[p]; })) skip('missing something the message needs');
    else { seen[key] = true; plan.toSend.push({ number: n + 1, email: email, fields: fields }); }
  }
  return plan;
}

function checkSettings_() {
  if (BASES.indexOf(SETTINGS.basis) < 0) throw new Error('Set "basis" to one of: ' + BASES.join(', ') + '. If none fits, don\'t send.');
  ['subject', 'body', 'senderName', 'replyTo', 'businessDetails', 'testAddress', 'optOutLine'].forEach(function (k) {
    if (!SETTINGS[k].trim()) throw new Error('Fill in "' + k + '" in the settings.');
  });
  ['replyTo', 'testAddress'].forEach(function (k) {
    if (!EMAIL.test(SETTINGS[k])) throw new Error('"' + k + '" isn\'t a valid email address.');
  });
}

function placeholders_() {
  var found = (SETTINGS.subject + '\n' + SETTINGS.body).match(/\{\{[^{}]*\}\}/g) || [];
  return found.map(function (p) { return p.slice(2, -2).trim().toLowerCase(); });
}

function message_(row) {
  var fill = function (text) {
    return text.replace(/\{\{([^{}]*)\}\}/g, function (_, p) { return row.fields[p.trim().toLowerCase()]; });
  };
  var body = fill(SETTINGS.body).trim();
  var footer = SETTINGS.optOutLine + '\n\n' + SETTINGS.businessDetails;
  var message = {
    to: row.email,
    subject: fill(SETTINGS.subject).replace(/\s+/g, ' ').trim(),
    body: body + '\n\n--\n' + footer,
    htmlBody: '<div style="font-family:sans-serif;line-height:1.5">' + html_(body) +
      '<hr style="border:0;border-top:1px solid #ccc"><div style="color:#555;font-size:13px">' + html_(footer) + '</div></div>',
    name: SETTINGS.senderName,
    replyTo: SETTINGS.replyTo
  };
  var file = attachment_();
  if (file) message.attachments = [file];
  return message;
}

/** Plain text to HTML: everything escaped, so a name can never turn into markup. */
function html_(text) {
  var safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return safe.split(/\n{2,}/).map(function (p) { return '<p>' + p.replace(/\n/g, '<br>') + '</p>'; }).join('');
}

/** Changes whenever the message or the attachment does, so an untested message can't go out. */
function fingerprint_() {
  var file = attachment_();
  var parts = JSON.stringify(SETTINGS) + (file ? Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, file.getBytes())) : '');
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, parts, Utilities.Charset.UTF_8));
}

// ATTACHMENT: with no attachment, replace the inside of this function with "return null;" and Google won't
// ask for access to your Drive.
var attachmentCache_ = null;
function attachment_() {
  if (!SETTINGS.attachmentId) return null;
  if (!attachmentCache_) attachmentCache_ = DriveApp.getFileById(SETTINGS.attachmentId).getBlob();
  if (attachmentCache_.getContentType() !== 'application/pdf') throw new Error('The attachment must be a PDF.');
  return attachmentCache_;
}

function skippedText_(plan) {
  var reasons = Object.keys(plan.skipped);
  return reasons.length ? 'Left out: ' + reasons.map(function (r) { return plan.skipped[r] + ' ' + r; }).join(', ') + '.\n' : '';
}

function report_(work) {
  var text;
  try { text = work(); } catch (e) { text = 'Stopped. ' + (e.message || e); }
  SpreadsheetApp.getUi().alert(text);
}

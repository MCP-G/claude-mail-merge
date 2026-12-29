# Mail merge for Claude

**Email your whole customer list from your own Gmail, one personal email each, without the mistake that keeps you awake.** No email platform and no subscription. Claude cleans the list and sets it up, and you press send.

Most mail merge scripts are a loop and a prayer. Run one twice and everyone gets it twice. This one is built around what goes wrong:

| What goes wrong | What this does |
|---|---|
| You run it twice, or it dies halfway | Each person is marked in the Sheet *before* their email goes. Nobody is ever retried without you. |
| You email someone who asked you to stop | It won't run without an opt-out list, and checks it every time. |
| You spot the typo after 400 have gone | It won't send until you've sent yourself a test of *exactly* that message. Change a comma and you test again. |
| "Hi ," or "Hi {{Nmae}}" | Missing names get a fallback, and unknown fields stop it before it starts. |
| You hit Google's daily limit | It stops tidily, tells you, and carries on where it left off the next day. |
| You weren't really allowed to email them | Claude asks why you can before it touches the list. If there's no good answer, it stops. |

## Install

In Claude Code:

```
/plugin marketplace add MCP-G/claude-mail-merge
/plugin install mail-merge@claude-mail-merge
```

Then say something like:

> Send our new price list to everyone in contacts.csv

**Anywhere else that takes skills:** copy the [`mail-merge`](plugins/mail-merge/skills/mail-merge) folder.

## What happens next

1. **Claude asks why you can email these people**: they said yes, they're customers, they're companies, or it isn't marketing.
2. **It cleans the list.** Duplicates, typos, opt-outs and excluded domains go, and you see what was removed and why.
3. **You agree the message**, word for word.
4. **You paste one script into a Google Sheet.** It adds a menu with three choices: check, send me a test, send to everyone.
5. **You type the number of people to confirm.** Type anything else and nothing goes.

## Without Claude

The two parts work on their own. The list cleaner needs only Python:

```bash
git clone https://github.com/MCP-G/claude-mail-merge.git && cd claude-mail-merge && python3 plugins/mail-merge/skills/mail-merge/scripts/clean_list.py examples/contacts.csv --opt-outs examples/opt-outs.csv --exclude example.org -o merge
```

```text
6 contacts read
  - 1 duplicate
  - 1 excluded domain
  - 1 not a valid single address
  - 1 opted out
2 left to send to
```

For the sender, paste [`MailMerge.gs`](plugins/mail-merge/skills/mail-merge/templates/MailMerge.gs) into your Sheet's Apps Script editor and fill in the settings at the top.

## How many can I send?

Google lets a script email **100 people a day** from a personal Gmail account, and **1,500** from Google Workspace ([Google's figures](https://developers.google.com/apps-script/guides/services/quotas)). Many guides quote 500 and 2,000, but those aren't the limits for scripts.

If you email more people than that, or do it every week, use a proper email service. You'll want its one-click unsubscribe and bounce handling.

## Limits

- **It hasn't sent a real campaign yet.** The script is tested against a stand-in for Google, not a live account. Try it on a Sheet with two of your own addresses first.
- **Opt-outs come by reply.** Someone has to read them and add them to the list.
- **The legal checks are for the UK**, and they're a guide, not legal advice. Other countries differ.
- **Claude follows the skill well, but not perfectly.** The checks in the script don't depend on Claude.

## Contributing

Corrections are welcome, above all with a link to the official page: see [CONTRIBUTING.md](CONTRIBUTING.md). For anything sensitive, see [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE). Gmail, Google Sheets, Google Workspace and Google Drive are trade marks of Google LLC. This project isn't affiliated with or endorsed by Google or Anthropic.

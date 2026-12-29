#!/usr/bin/env python3
"""Clean a contact list for a mail merge. Sends nothing and uses no network.

    python3 clean_list.py contacts.csv --opt-outs opt-outs.csv --exclude example.org -o out/

Writes two files:
  recipients.csv  Email, Name, any --keep columns, Status (blank): ready to import into the Google Sheet
  removed.csv     every row left out, with its row number and the reason

CSV needs only Python's standard library. For .xlsx, install openpyxl first.
"""
import argparse
import csv
import io
import re
import sys
from collections import Counter
from pathlib import Path

# Deliberately stricter than the email standards: anything unusual goes to a person, not into the send list.
EMAIL = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._%+'-]*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}")
EMAIL_HEADERS = ("email", "email address", "e-mail", "e-mail address", "contact email")
NAME_HEADERS = ("name", "contact name", "full name", "first name", "company", "company name")
# Free mailboxes usually belong to a person or sole trader, who need consent or an existing-customer basis.
PERSONAL = {
    "gmail.com", "googlemail.com", "hotmail.com", "hotmail.co.uk", "outlook.com", "live.com", "live.co.uk", "msn.com",
    "yahoo.com", "yahoo.co.uk", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "aol.co.uk",
    "btinternet.com", "sky.com", "virginmedia.com", "ntlworld.com", "talktalk.net", "proton.me", "protonmail.com",
}


class ListError(Exception):
    """A problem the person running this has to settle."""


def read_rows(path):
    path = Path(path)
    kind = path.suffix.lower()
    if kind == ".xlsx":
        try:
            from openpyxl import load_workbook
        except ImportError:
            raise ListError("Reading .xlsx needs openpyxl. Install it in a virtual environment, or save the sheet as CSV.")
        sheet = load_workbook(path, read_only=True, data_only=True).worksheets[0]
        return [["" if c is None else str(c) for c in row] for row in sheet.iter_rows(values_only=True)]
    if kind == ".numbers":
        raise ListError("Open the file in Numbers and use File > Export To > CSV, then run this on the CSV.")
    if kind not in (".csv", ".txt", ".tsv"):
        raise ListError(f"Can't read {kind or 'this kind of'} files. Save the list as CSV.")
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", errors="replace")  # what Excel on Windows saves by default
    first = text.split("\n", 1)[0]
    delimiter = max(",;\t", key=first.count) if any(d in first for d in ",;\t") else ","
    return list(csv.reader(io.StringIO(text, newline=""), delimiter=delimiter))


def find_column(header, wanted, choices, what):
    lower = [h.strip().lower() for h in header]
    if wanted:
        if lower.count(wanted.strip().lower()) != 1:
            raise ListError(f'Expected one column called "{wanted}". The columns are: {", ".join(header)}')
        return lower.index(wanted.strip().lower())
    hits = [i for i, h in enumerate(lower) if h in choices]
    if len(hits) == 1:
        return hits[0]
    if what == "name" and not hits:
        return None
    raise ListError(f'Can\'t tell which column is the {what}. Choose one with --{what}-column. The columns are: {", ".join(header)}')


def tidy(value):
    """One line, and never something a spreadsheet would run as a formula."""
    return " ".join(value.split()).lstrip("=+-@ ")


def read_opt_outs(path):
    """Addresses or @domains, one per row, in any column. A missing file is an error: it must not pass silently."""
    if not Path(path).is_file():
        raise ListError(f"No opt-out list at {path}. If nobody has opted out yet, make an empty file there.")
    found = set()
    for row in read_rows(path):
        for cell in row:
            cell = cell.strip().lower()
            if EMAIL.fullmatch(cell) or (cell.startswith("@") and EMAIL.fullmatch("x" + cell)):
                found.add(cell)
    return found


def clean(rows, email_column=None, name_column=None, keep=(), opt_outs=(), exclude=(), remove=()):
    if not rows:
        raise ListError("The list is empty.")
    header = [h.strip() for h in rows[0]]
    if any(EMAIL.fullmatch(h) for h in header):
        raise ListError("The first row looks like a contact, not headings. Add a heading row, such as Email,Name.")
    email_at = find_column(header, email_column, EMAIL_HEADERS, "email")
    name_at = find_column(header, name_column, NAME_HEADERS, "name")
    keep_at = [(k, find_column(header, k, (), "keep")) for k in keep]
    domains = {"@" + d.strip().lower().lstrip("@") for d in exclude}
    opt_outs = {o.strip().lower() for o in opt_outs}
    remove = {r.strip().lower() for r in remove}

    kept, removed, seen = [], [], set()
    for number, row in enumerate(rows[1:], start=2):
        if not any(c.strip() for c in row):
            continue
        cell = lambda i: row[i].strip() if i is not None and i < len(row) else ""
        email = cell(email_at)
        key = email.lower()
        domain = "@" + key.rpartition("@")[2]
        reason = (
            "no email address" if not email
            else "not a valid single address" if not EMAIL.fullmatch(email) or ".." in email
            else "opted out" if key in opt_outs or domain in opt_outs
            else "excluded domain" if domain in domains
            else "removed by request" if key in remove
            else "duplicate" if key in seen
            else None
        )
        if reason:
            removed.append((number, email, tidy(cell(name_at)), reason))
            continue
        seen.add(key)
        kept.append([email, tidy(cell(name_at))] + [tidy(cell(i)) for _, i in keep_at])
    return kept, removed


def write_csv(path, header, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def main(argv=None):
    p = argparse.ArgumentParser(description="Clean a contact list for a mail merge.")
    p.add_argument("list")
    p.add_argument("--email-column")
    p.add_argument("--name-column")
    p.add_argument("--keep", action="append", default=[], metavar="COLUMN", help="another column to use in the message")
    p.add_argument("--opt-outs", required=True, metavar="FILE", help="everyone who has ever said stop (may be empty)")
    p.add_argument("--exclude", action="append", default=[], metavar="DOMAIN")
    p.add_argument("--remove", action="append", default=[], metavar="EMAIL")
    p.add_argument("-o", "--out", default=".", metavar="FOLDER")
    a = p.parse_args(argv)
    try:
        rows = read_rows(a.list)
        kept, removed = clean(rows, a.email_column, a.name_column, a.keep, read_opt_outs(a.opt_outs), a.exclude, a.remove)
    except (ListError, OSError) as e:
        print(f"Stopped: {e}", file=sys.stderr)
        return 1
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    write_csv(out / "recipients.csv", ["Email", "Name", *a.keep, "Status"], [[*r, ""] for r in kept])
    write_csv(out / "removed.csv", ["Row", "Email", "Name", "Reason"], [(n, tidy(e), name, why) for n, e, name, why in removed])

    print(f"{len(kept) + len(removed)} contacts read")
    for why, n in Counter(r[3] for r in removed).most_common():
        print(f"  - {n} {why}")
    print(f"{len(kept)} left to send to")
    unnamed = sum(1 for r in kept if not r[1])
    if unnamed:
        print(f"  ! {unnamed} have no name: they'll get the fallback greeting")
    personal = sum(1 for r in kept if r[0].lower().rpartition("@")[2] in PERSONAL)
    if personal:
        print(f"  ! {personal} use a personal mailbox (Gmail, Outlook and so on): treat them as individuals, not companies")
    return 0


if __name__ == "__main__":
    sys.exit(main())

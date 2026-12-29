import csv
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).parent.parent / "plugins/mail-merge/skills/mail-merge/scripts/clean_list.py"
sys.path.insert(0, str(SCRIPT.parent))
import clean_list as c  # noqa: E402


class Clean(unittest.TestCase):
    def reasons(self, rows, **kw):
        kept, removed = c.clean([["Email", "Name"], *rows], **kw)
        return [k[0] for k in kept], {r[1]: r[3] for r in removed}

    def test_every_reason(self):
        kept, removed = self.reasons(
            [["a@example.com", "A"], ["A@Example.com", "again"], ["2@2", "x"], ["", "no email"], ["b@example.org", ""],
             ["stop@example.com", ""], ["any@gone.example", ""], ["mike@example.com", ""], ["", ""]],
            opt_outs={"STOP@example.com", "@gone.example"}, exclude=["example.org"], remove=["Mike@example.com"])
        self.assertEqual(kept, ["a@example.com"])
        self.assertEqual(removed, {
            "A@Example.com": "duplicate", "2@2": "not a valid single address", "": "no email address",
            "b@example.org": "excluded domain", "stop@example.com": "opted out", "any@gone.example": "opted out",
            "mike@example.com": "removed by request"})

    def test_similar_domains_are_not_excluded(self):
        kept, _ = self.reasons([["a@notexample.org", ""], ["b@sub.example.org", ""]], exclude=["@example.org"])
        self.assertEqual(kept, ["a@notexample.org", "b@sub.example.org"])

    def test_refuses_odd_addresses(self):
        for bad in ["a@x.com, b@x.com", "a@x.com;b@x.com", "Sam <a@x.com>", "a@x", "a b@x.com", "=a@x.com", "a@-x.com", "a..b@x.com", "a@x.com\nBcc: b@x.com"]:
            self.assertEqual(self.reasons([[bad, ""]])[0], [], bad)

    def test_names_cannot_become_formulas(self):
        kept, _ = c.clean([["Email", "Name"], ["a@x.com", '=HYPERLINK("http://x")'], ["b@x.com", "  Sam \n Lee "]])
        self.assertEqual([k[1] for k in kept], ['HYPERLINK("http://x")', "Sam Lee"])

    def test_asks_rather_than_guessing_columns(self):
        with self.assertRaisesRegex(c.ListError, "which column is the email"):
            c.clean([["Contact", "Notes"], ["a@x.com", ""]])
        with self.assertRaisesRegex(c.ListError, "which column is the name"):
            c.clean([["Email", "Company", "First name"], ["a@x.com", "X", "A"]])
        with self.assertRaisesRegex(c.ListError, "looks like a contact"):
            c.clean([["a@x.com", "Sam"]])


class CommandLine(unittest.TestCase):
    def run_it(self, data, opt_outs="", args=()):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "in.csv").write_bytes(data)
            if opt_outs is not None:
                (d / "stop.csv").write_text(opt_outs)
            r = subprocess.run([sys.executable, str(SCRIPT), str(d / "in.csv"), "--opt-outs", str(d / "stop.csv"), "-o", str(d / "out"), *args], capture_output=True, text=True)
            out = d / "out/recipients.csv"
            return r, list(csv.reader(out.read_text(encoding="utf-8").splitlines())) if out.exists() else None

    def test_excel_csv_semicolons_accents_and_line_breaks(self):
        text = 'Name;E-mail;Shop\r\nZoë;zoe@example.com;"High\r\nStreet"\r\nSam;sam@gmail.com;Bath\r\n'
        for data in (text.encode("cp1252"), text.encode("utf-8-sig")):
            r, rows = self.run_it(data, args=["--keep", "Shop"])
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(rows, [["Email", "Name", "Shop", "Status"], ["zoe@example.com", "Zoë", "High Street", ""], ["sam@gmail.com", "Sam", "Bath", ""]])
            self.assertIn("1 use a personal mailbox", r.stdout)

    def test_missing_opt_out_list_stops_everything(self):
        r, rows = self.run_it(b"Email\na@x.com\n", opt_outs=None)
        self.assertEqual((r.returncode, rows), (1, None))
        self.assertIn("No opt-out list", r.stderr)

    def test_opt_outs_are_found_in_any_column(self):
        r, rows = self.run_it(b"Email\na@x.com\nb@x.com\n", opt_outs="Date,Address\n2026-01-01,A@X.com\n")
        self.assertEqual(rows, [["Email", "Name", "Status"], ["b@x.com", "", ""]])


if __name__ == "__main__":
    unittest.main()

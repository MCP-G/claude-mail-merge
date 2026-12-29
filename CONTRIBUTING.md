# Contributing

- **Corrections are the most useful thing you can send**, above all to the limits and the legal points. Link to the official page.
- Don't weaken the rules at the top of the skill, or the checks before sending. They're the point of it.
- Every change to the script or the list cleaner needs a test. Run both sets:

```bash
python3 -m unittest discover -s tests && node --test tests/*.mjs
```

- Run `claude plugin validate .` before you open a pull request.
- **No real contact lists**, not even a few rows. Use `example.com` addresses.

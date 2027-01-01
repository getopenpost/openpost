### Security

- Diagnostic reports that cannot prove which installation sent them no longer open or change verified issues. They wait until three separate networks report the same failure, then appear once under **Unverified** in the owner console.
- Browser errors that people send through their own OpenPost now appear under **Browser errors** in the owner console. They need only one report, never send an alert, and cannot take the place of reports from the server itself.
- Self-hosted instances keep sending reports as before and need no changes. The receiver stores only a hash of the sending network, and deletes it after about a day.

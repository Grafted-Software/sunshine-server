# Contributing to the Sunshine server

Thanks for your interest. The server's code is public so anyone can read what it stores, check how partner emails are
sent, and run their own copy. **Pull requests from outside the project aren't accepted yet.** Issues are welcome.

Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

## Developing

```bash
bun install
bun test
bunx tsc --noEmit
```

Both must pass before a change lands. Run a self-hosted copy with Docker as the README describes.

## Rules the project follows

- **Labels only.** The server never receives screenshots, page text or OCR, and stores events only until the digest
  that reports them is sent. A change to what it stores updates the privacy policy (`site/privacy.html`) too.
- **Migrations are append-only.** `migrations/000N_*.sql` are shared by SQLite (Docker) and D1 (managed). Add a new
  file; never edit one that has shipped.
- **Every client gets the same features.** A new tuning field, model slot or endpoint is designed for iOS, Mac and
  Windows alike.
- **Your own copy, your own name.** A public fork or hosted service uses its own name ([TRADEMARKS.md](TRADEMARKS.md)),
  its own domain and its own mail sender.

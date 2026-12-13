# Security policy

## Reporting

Do not disclose an unpatched vulnerability in a public issue. Use GitHub's private vulnerability reporting feature when enabled, or email `enve.audiobook@gmail.com`. Include reproduction steps, affected version, and impact using synthetic data. Remove credentials, account information, catalog addresses, and book files from reports.

Security fixes target the current `main` branch.

## Service boundaries

- Registration defaults to invitations. The first administrator is created through the operator's setup CLI.
- Browser sign-in stays on loopback until a public origin is configured. Use HTTPS for remote deployments.
- Preserve HttpOnly cookie sessions, CSRF checks, origin validation, password hashing, sign-in throttling, role checks, and account revocation behavior.
- Only administrators can connect library servers. Normal Grimmory and Audiobookshelf passwords are exchanged for tokens and are not saved. OPDS credentials and provider tokens are stored in an owner-readable file beside the database, or supplied through operator configuration. Saved secrets must never appear in API responses or logs. Connection details are visible only to administrators.
- Treat uploaded and imported book content as untrusted. Preserve the archive limits, sanitization, and content security policies in the reader.
- Private journals and reading positions are access-controlled by the application. The server operator can read the database and backups; this is not end-to-end encryption.
- Development fixture servers are local test tools, not deployment entry points.

See the README for reverse-proxy configuration, backups, and the supported runtime differences.

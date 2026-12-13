# Third-party reader sessions

Enve Library accepts a normal authenticated account session without a vendor app identity, device key registration or per-request app signatures. The server no longer offers app attestation enrollment or advertises Android key attestation. Clients that insist on enrolling a device must support ordinary session login to use this fork.

For a local account, send JSON containing `username` and `password` to `POST /api/v1/auth/login` over HTTPS. Use the returned access token in the `Authorization: Bearer` header. For example, request `GET /api/v1/dashboard/widgets/currently-reading` or `GET /api/v1/notebook/entries`. Handle expiration and sign-out, and keep credentials and tokens out of logs.

A signed-in user still needs the right library, role and feature permissions. Session-only endpoints reject delegated API keys. Refer to [API keys](API_KEYS.md) for automation. OPDS, Kobo, KOReader and Book Club have their own login flows.

Operators upgrading an existing instance should review user access to paid services such as AI tools. Any authorized session can now call those endpoints, including sessions from third-party readers.

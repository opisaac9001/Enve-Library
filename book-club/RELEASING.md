# Releases

## Verify the candidate

```sh
npm test
npm run verify:release
node scripts/verify-release.mjs --docker
```

The release checks use temporary databases, generated books, and loopback ports. The Node check covers setup, permissions, invitations, browser sessions, shared files, and backup/restore. The Docker check builds the image and tests its packaging and setup. Both remove their fixtures when finished. Docker retains its normal build cache.

Also run the Worker tests when shared handlers or Worker behavior change. Test catalog changes against disposable instances of the affected provider. See [CONTRIBUTING.md](CONTRIBUTING.md).

Exercise sign-in, reading plans, discussions, the journal, and the browser reader. Check console errors and use fictional data in published screenshots.

## Review the source

- Inspect the complete diff and run a secret scan, such as `gitleaks dir --redact .`.
- Exclude runtime data, local configuration, credentials, and private Git history.
- Check source links in `src/accounts.mjs`, `Dockerfile`, `public/index.html`, and `package.json`.
- Retain `LICENSE`, `NOTICE.md`, `THIRD_PARTY_NOTICES.md`, and the vendored licenses. Verify checksums when updating a library.
- Update setup instructions and API docs for changed behavior.

## Publish

Push the reviewed commit and check that GitHub Actions passes. Tag releases only after verification. A private repository stays private until the maintainer explicitly requests the visibility change.

Before making the repository public, review Discussions and the support links. Check that the default source URL will be accessible to users of a deployed instance.

After changing visibility, check these GitHub settings:

- Protect `main`: require the `node (24)`, `node (26)`, `docker`, and `worker` checks with the branch up to date. Require pull requests, dismiss stale reviews, enforce the rules for administrators, and require linear history. Keep force pushes and branch deletion disabled.
- Enable private vulnerability reporting, secret scanning, and push protection.
- Keep Actions tokens read-only and Dependabot security updates enabled.

GitHub did not allow branch protection or secret scanning on this private repository's current plan. The source has been scanned locally; enable the hosted protections when the repository becomes public.

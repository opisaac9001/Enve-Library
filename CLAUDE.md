# Enve Library

Use the workspace instructions and work on main. Enve Library is a standalone Node.js service with SQLite accounts, catalog and permissions, and managed media files. Browser modules in web/ and the mobile apps share /api/v1. Maintain the optional Grimmory integration during migration and keep its access grants private. Never commit database, environment or credential files.

Read README.md and VERIFICATION.md. Run node --test test/*.test.mjs after changes. Validate Compose with docker-compose config -q. Exercise affected browser workflows at desktop and phone widths. Check mobile contracts against both Enve Book Player clients. Preserve Hearth, Discover, Listen, Clubs and Notebook order, their phone tab bar and the dark brown and parchment color schemes.

Keep catalog work paginated, bounded and account scoped. Verify access before every media or sync operation. Keep exact Readium locators and independent reading, narration and listening timestamps. Keep upstream source and notices under vendor/. Avoid editing vendor code to implement service features. Use original modules in lib/ and original web assets.

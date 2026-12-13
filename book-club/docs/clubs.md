# Using a book club

## Start a club

1. An administrator opens **Admin**, chooses a registration policy, and gives a member the **Host** role.
2. The host opens **Start or join a club**, names the club, and adds a book and checkpoints. Books can be added by title and author; a catalog is optional.
3. The host shares a club invitation with existing members. To invite someone who has no account yet, ask an administrator for a sign-up invitation tied to the club.

New members choose a username and password and receive a recovery key. Keep that key: it is how you recover a forgotten password.

Administrators can select **Unlimited uses** when creating a sign-up invitation or a club welcome link. The link keeps a usage count and remains usable until its expiry or revocation. Welcome links also stop working when their club invitation is revoked. Unlimited uses does not extend the expiry date.

## Roles and invitations

| Role | Permissions |
| --- | --- |
| Member | Join clubs, check in, discuss, nominate books, vote, and download copies shared with the club. |
| Host | Manage their own clubs, reading plans, invitations, sessions, and moderation. Browse catalogs granted by an administrator. |
| Administrator | Manage accounts, registration, library grants, and every club. |

Sharing a library copy requires both a catalog grant and the copy-sharing permission. Administrators can import directly. Administrators handle [library connections](hosting.md#catalog-plugins) in **Admin → Libraries**.

A sign-up invitation creates an account; a club invitation joins a club. A combined invitation does both. Registration policy still applies, and a failed club join does not create an account or consume the sign-up invitation. Hosts cannot change registration policy or account roles.

Hosts must hand over their clubs before leaving them or becoming ordinary members. The service prevents removal of the last enabled administrator. Disabling an account revokes its sessions immediately. Deleting a host's account transfers its clubs to an eligible member or administrator, or deletes them if nobody can take over.

## Reading plans and progress

Use the reading map to check in at a checkpoint or share a percentage. Sharing a percentage is optional. The map shows only check-ins and shared progress, not private reader positions or activity times.

Read your own copy in any app or on paper, or use a copy shared by the host. You can label checkpoints with your edition's pages, chapters, or audio timestamps; those labels are private to you.

After you start a shared copy in the browser, **Home** shows **Continue reading** or **Continue listening** for your most recent active read with a saved place. Open it to resume at your place. The card and saved place are private to your profile.

Hosts can save plan templates, apply them with a start date and interval, and change checkpoint dates. Plans preserve local times across daylight-saving changes.

## Discussions and moments

Post in a checkpoint discussion or leave a thought, quote, or prediction in **Moments**. Spoilers stay hidden until a reader checks in at that checkpoint or chooses to reveal them. Predictions remain sealed until their reveal checkpoint or the end of the read, including for hosts and administrators.

In a discussion, load older posts to keep reading the thread, or copy a link to a particular post or reply. **Jump to unread** finds the first post you haven’t marked as read. Use **Mark caught up** after reading the thread. Your place in the discussion is private.

In a shared EPUB, select a passage to start a conversation. Review the audience before posting. Passage links belong to that exact copy and are not reused when the host replaces it. PDFs and audiobooks use checkpoint discussions.

When a reading ends, its scrapbook collects featured moments, popular reactions, predictions, reviews, and a timeline. Deleted or hidden content stays excluded.

## Choose the next book

Nominate a book with a reason, then vote. The host can put books into a reading queue and assign planned dates. Starting the next reading is always a host action; reaching a planned date does not start it automatically.

Hosts and administrators can open **Library** directly from the club’s navigation, choose a connected library, and search its titles and authors. Select a cover to see the reading and sharing actions available for that book.

Choose the book for the next reading to review its title, checkpoints, and optional shared copy before starting. You can also nominate it or share an available copy with the current reading. Libraries with browsing access only still let you choose and nominate titles; members bring their own copies.

If a copy import fails, check **Club copy** on the reading page. Use **Retry import** while the original selection is still available. Administrators can open that library’s connection from the same notice to check it.

Use **Previous page** and **Next page** to browse, or **Library home** to return to the beginning. Format filters narrow the current page, so another page may contain more matching books. Library cover artwork appears when available, with a title cover for books that have none. Select a cover to open its details; close the details or press Escape to return to the shelf.

## Sessions and reminders

Hosts can offer up to 12 times in a meeting poll. Members answer yes, maybe, or no, and the host uses the result to schedule a session. Sessions support RSVPs and calendar export.

A quiet room has a host-controlled reading timer followed by discussion. Joining the room shares your presence temporarily; opening its page alone does not.

Enable reminders in **Settings** for upcoming sessions or checkpoints. They are off by default and respect club mutes. Notifications stay inside the service; it sends no email or push notifications.

## Profiles, shelves, and the feed

Choose an avatar, bio, and genres, and decide whether to appear in people search. Follow requests require approval by default. Following someone does not grant access to their clubs.

Shelf entries are private unless shared with followers or the instance. Adding a book to a shelf does not publish a post. Reviews, recommendations, questions, and updates each have their own audience. Blocking ends follows in both directions and hides content between the two members.

Book metadata is entered locally. An existing ISBN matches first; otherwise both title and author must match without conflicting ISBNs. A host can edit books they added, and administrators can edit any book record. Editions can be linked to one book page.

## Journal

Save dated entries, quotes, favorites, and links to club reads. Set a yearly goal or export the journal as JSON. The journal and year in review are visible only to you through the website and API, including when another account is an administrator. The server operator can still read the database and backups.

Sharing a journal entry creates a separate post. Nothing is published automatically.

## Account recovery

Use **Settings** to change your password, replace a recovery key, sign out other devices, or delete your profile. Sensitive account changes require your current password.

Restoring a password account with its recovery key signs out other devices and issues a replacement key. You then have five minutes to set a new password without the old one. Older accounts that use only recovery keys can add a password after recovery.

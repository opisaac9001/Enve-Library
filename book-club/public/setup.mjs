const statusNames = { ok: "OK", warning: "Check", error: "Problem" };
const policyNames = { invite: "People with a sign-up invitation", open: "Anyone with the address", closed: "No one" };
const firstClubSteps = ["Name the club", "Choose the first book", "Plan checkpoints", "Invite a reader"];
const stepNotes = { done: "Done: ", ready: "Filled in, not saved yet: ", later: "Left for later: ", todo: "" };
const guideKey = "enve.book-club.hidden-club-guides";
const blankFirstClub = () => ({ step: 0, name: "", title: "", author: "", checkpoints: "", firstDue: "", interval: "7", clubID: null, book: false, planned: 0, invitation: null });

export function createSetup(ui) {
  const { api, node, title, quiet, panel, line, list, badge, input, area, choices, button, form, actionRow, toast, render, refocus, count, dateTime, day, fileSize } = ui;
  let first = null;

  const load = () => api("admin/diagnostics");
  const remaining = (data) => data.setup.steps.filter(({ done }) => !done).length;
  const command = (text) => node("pre", { class: "command" }, node("code", {}, text));
  const facts = (rows) => node("dl", { class: "facts" }, rows.filter(Boolean).map(([term, value]) => node("div", {}, node("dt", {}, term), node("dd", {}, value))));
  const mark = (status) => node("span", { class: "check check-" + status }, statusNames[status] ?? status);
  const severity = { error: 0, warning: 1, ok: 2 };

  function reminder(data, open) {
    if (data.setup.completedAt != null) return null;
    const left = remaining(data);
    return panel(node("div", { class: "between" },
      node("div", {}, node("strong", {}, left ? count(left, "setup step") + " left" : "Setup steps are done"),
        quiet(left ? "Registration, invitations, hosts, libraries and the first club." : "Mark setup finished to hide this note.")),
      button("Open the setup guide", open, { class: "primary" })));
  }

  function guide(data, { accounts, invitations, grants, libraries, startClub }) {
    const done = Object.fromEntries(data.setup.steps.map((step) => [step.id, step.done]));
    const policy = data.registration.policy;
    const left = remaining(data);
    const step = (id, heading, ...body) => node("li", { class: "step" + (done[id] ? " done" : "") },
      node("div", { class: "step-mark", "aria-hidden": "true" }, done[id] ? "✓" : ""),
      node("div", { class: "stack" }, node("h3", {}, heading, node("span", { class: "sr-only" }, done[id] ? " (done)" : " (to do)")), body));
    const steps = node("ol", { class: "steps" },
      step("administrator", "An administrator exists",
        quiet("Created on the server with the setup command, never from a browser. You’re signed in as one."),
        data.counts.administrators < 2 && quiet("Consider a second administrator in Accounts, so one lost password can’t lock everyone out.")),
      step("registration", "Decide who can create a profile",
        quiet((data.registration.chosenByAdministrator ? "" : "The server default is in use; save to confirm it. ") +
          "New profiles are always members, and a club invitation never bypasses this choice."),
        form("Save choice", async (fields) => {
          await api("admin/registration", "PUT", { policy: fields.get("policy") });
          await ui.refreshDiscovery();
          toast("Registration setting saved.");
          await render();
        }, choices("Registration", "policy", Object.entries(policyNames), policy))),
      step("invitation", "Invite your first readers",
        quiet(policy === "invite" ? "Create a sign-up invitation and send the link privately. Tie it to a club to bring someone straight in." :
          policy === "open" ? "Anyone with the address can create a profile, so invitations are optional." :
            "Nobody new can create a profile until you change the choice above."),
        policy !== "closed" && line(button("Go to sign-up invitations", invitations))),
      step("host", "Choose who hosts clubs",
        quiet("Hosts start and run their own clubs. In Accounts, set a member’s role to Host. “Shares copies” is a separate permission for publishing a library copy to a club."),
        line(button("Go to accounts", accounts))),
      step("library", "Connect a library (optional)",
        quiet(data.catalogs.length ? count(data.catalogs.length, "library is", "libraries are") + " connected. Grant hosts access under Accounts and access." :
          "Clubs work without one; members bring their own copies."),
        libraries ? quiet("Sign in once from the Libraries tab. Saved passwords and keys are never shown again.") :
          node("details", {}, node("summary", {}, "How the server operator adds a library"),
            quiet("Copy config/catalogs.example.json to config/catalogs.json and config/catalog.env.example to config/catalog.env. Point BOOK_CLUB_CATALOG_CONFIG at the first, keep the credentials in the second, then restart the service. The README lists each step.")),
        (libraries || data.catalogs.length > 0) && line(libraries && button("Connect a library", libraries),
          data.catalogs.length > 0 && button("Go to library grants", grants))),
      step("club", "Start the first club",
        quiet("Hosts and administrators can start clubs. The guided start covers the name, first book, checkpoints and an invitation. No library is needed."),
        line(button(done.club ? "Start another club" : "Start the first club", startClub))));
    const finished = data.setup.completedAt != null;
    return node("div", { class: "stack" },
      panel(title(finished ? "Setup guide" : "Getting this instance ready"),
        quiet(finished ? "Marked finished on " + day(data.setup.completedAt) + ". The steps stay here for reference." :
          left ? left + " of " + data.setup.steps.length + " steps left. A step is ticked once the server sees it done." : "Every step is done."),
        steps,
        line(finished ? button("Reopen the guide", async () => {
          await api("admin/setup", "PUT", { completed: false });
          await render();
        }) : button(left ? "Mark setup finished anyway" : "Mark setup finished", async () => {
          await api("admin/setup", "PUT", { completed: true });
          toast("Setup marked finished.");
          await render();
        }, { class: left ? undefined : "primary" }))));
  }

  function beginFirstClub() {
    if (!first || first.clubID) first = blankFirstClub();
  }

  function resetFirstClub() {
    first = null;
  }

  // A step is ticked only once the server holds it.
  function firstClubProgress(draft) {
    const saved = draft.clubID != null;
    const states = [saved ? "done" : draft.step > 0 ? "ready" : "todo", saved ? (draft.book ? "done" : "later") : draft.step > 1 ? "ready" : "todo",
      saved ? (draft.planned ? "done" : "later") : "todo", draft.invitation ? "done" : "todo"];
    return node("ol", { class: "journey", "aria-label": "Steps to start a club" }, firstClubSteps.map((text, index) =>
      node("li", { class: states[index] === "todo" ? undefined : states[index], "aria-current": index === draft.step ? "step" : undefined },
        node("span", { class: "sr-only" }, index === draft.step ? "Current step: " : stepNotes[states[index]]), text)));
  }

  function firstClub({ created, open, invitationDetails }) {
    first ??= blankFirstClub();
    const draft = first;
    const kept = (control, key) => {
      const field = control.querySelector("input, textarea");
      field.value = draft[key];
      field.addEventListener("input", () => { draft[key] = field.value; });
      return control;
    };
    const go = (step) => () => { draft.step = step; refocus("first-club-field"); return render(); };
    const create = async (withBook) => {
      const name = draft.name.trim();
      if (!name) throw new Error("Give the club a name first.");
      const labels = withBook ? draft.checkpoints.split("\n").map((text) => text.trim()).filter(Boolean) : [];
      if (labels.length > 24) throw new Error("A reading holds up to 24 checkpoints.");
      const spacing = Number(draft.interval) || 7;
      const checkpoints = labels.map((label, index) => {
        if (!draft.firstDue) return { label };
        const due = new Date(draft.firstDue + "T23:59:00");
        due.setDate(due.getDate() + index * spacing);
        return { label, dueAt: due.getTime() };
      });
      const result = await api("clubs", "POST", { name,
        ...(withBook ? { read: { title: draft.title, author: draft.author.trim() || null, series: null, checkpoints } } : {}) });
      Object.assign(draft, { clubID: result.id, book: withBook, planned: checkpoints.length, step: 3 });
      await created();
      refocus("first-club-invite");
      await render();
      toast("“" + name + "” is ready.");
    };
    // Every step ends in one row: Back, the step's primary action, then any shortcut.
    const back = (step) => button("Back", go(step));
    const withoutBook = () => button("Create without a book", () => create(false));
    const next = (step) => "Next: " + firstClubSteps[step].toLowerCase();
    const openClub = (text, primary) => button(text, () => {
      first = null;
      return open(draft.clubID);
    }, { class: primary ? "primary" : undefined, "data-focus": "first-club-open" });
    const steps = [
      () => actionRow(form(next(1), go(1),
        kept(input("Club name", "name", { required: true, maxlength: 72, "data-focus": "first-club-field" }), "name")), null, withoutBook()),
      () => actionRow(form(next(2), go(2),
        kept(input("Book title", "title", { required: true, maxlength: 160, "data-focus": "first-club-field" }), "title"),
        kept(input("Author (optional)", "author", { maxlength: 120 }), "author"),
        quiet("Type any book. A library is optional; members can always bring their own copies.")), back(0), withoutBook()),
      () => actionRow(form("Create club", () => create(true),
        quiet("Checkpoints are where members check in and talk without spoilers. You can add or change them later."),
        kept(area("Checkpoints, one per line (optional)", "checkpoints", "", { maxlength: 2600, placeholder: "Chapters 1–5\nChapters 6–12\nThe end", "data-focus": "first-club-field" }), "checkpoints"),
        node("div", { class: "controls" }, kept(input("First checkpoint date (optional)", "firstDue", { type: "date" }), "firstDue"),
          kept(input("Days between checkpoints", "interval", { type: "number", min: 1, max: 90 }), "interval"))), back(1)),
      () => [quiet("“" + draft.name.trim() + "”" + (draft.book ? " is reading “" + draft.title + "”." : " is created.") +
          " Invite a first reader now, or later from the club’s Members tab."),
        draft.invitation ? [node("div", { class: "stack" }, invitationDetails(draft.invitation, async () => {
          await api("clubs/" + draft.clubID + "/invite", "DELETE");
          draft.invitation = null;
          refocus("first-club-invite");
          await render();
          toast("Invitation revoked.");
        })), line(openClub("Open the club", true))] : line(button("Create an invitation", async () => {
          draft.invitation = await api("clubs/" + draft.clubID + "/invite", "POST");
          refocus("first-club-open");
          await render();
        }, { class: "primary", "data-focus": "first-club-invite" }), openClub("Skip and open the club", false))],
    ];
    return panel(title("Start a club"), firstClubProgress(draft),
      node("h3", {}, "Step " + (draft.step + 1) + " of " + firstClubSteps.length + ": " + firstClubSteps[draft.step]),
      steps[draft.step]());
  }

  function hiddenGuides() {
    try {
      const stored = JSON.parse(localStorage.getItem(guideKey) ?? "[]");
      return Array.isArray(stored) ? stored : [];
    } catch {
      return [];
    }
  }

  const guideHidden = (clubID) => hiddenGuides().includes(clubID);

  function hideGuide(clubID) {
    try { localStorage.setItem(guideKey, JSON.stringify([...new Set([...hiddenGuides(), clubID])].slice(-60))); } catch { /* the guide shows again next time */ }
  }

  function clubGuide(club, { hasBook, checkpoints, readers, chooseBook, planCheckpoints, invite }) {
    const steps = [
      [true, "Name the club", "“" + club.name + "” exists."],
      [hasBook, "Choose the first book", hasBook ? "The club has a book." : "Type any title. A library is optional and can come later.",
        !hasBook && ["Choose a book", chooseBook]],
      [checkpoints > 0, "Plan checkpoints", checkpoints > 0 ? count(checkpoints, "checkpoint") + " on the plan." :
        hasBook ? "Checkpoints give the club places to check in and talk without spoilers." : "Choose the book first.",
        hasBook && !checkpoints && ["Add checkpoints", planCheckpoints]],
      [readers > 1, "Invite a reader", readers > 1 ? count(readers, "member") + " in the club." : "You’re the only member so far. This is ticked when someone joins.",
        readers < 2 && ["Invite a reader", invite]],
    ];
    const left = steps.filter(([complete]) => !complete).length;
    if (!left) {
      hideGuide(club.id);
      return null;
    }
    // Only the earliest open step's action is primary, so the next move is obvious.
    const upNext = steps.findIndex(([complete, , , action]) => !complete && action);
    return node("section", { class: "panel club-guide", "aria-labelledby": "club-guide-heading" },
      node("div", { class: "between" },
        node("div", {}, node("span", { class: "eyebrow" }, "Getting started"), node("h2", { id: "club-guide-heading" }, count(left, "step") + " left for " + club.name)),
        button("Hide this guide", () => { hideGuide(club.id); return render(); })),
      node("ol", { class: "steps" }, steps.map(([complete, heading, note, action], index) => node("li", { class: "step" + (complete ? " done" : "") },
        node("div", { class: "step-mark", "aria-hidden": "true" }, complete ? "✓" : ""),
        node("div", { class: "stack" }, node("h3", {}, heading, node("span", { class: "sr-only" }, complete ? " (done)" : " (to do)")), quiet(note),
          action && line(button(action[0], action[1], { class: index === upNext ? "primary" : undefined })))))));
  }

  function health(data) {
    const problems = data.checks.filter(({ status }) => status !== "ok");
    const checks = [...data.checks].sort((a, b) => (severity[a.status] ?? 1) - (severity[b.status] ?? 1));
    const yes = (value, positive, negative) => value ? positive : negative;
    const schema = data.schema.current == null ? "Managed by the hosting platform" : data.schema.current ? "Up to date" : "Needs attention";
    const origin = data.publicOrigin && [["Public address", yes(data.publicOrigin.configured, "Configured", "Not configured (this computer only)")],
      ["HTTPS", yes(data.publicOrigin.https, "Yes", "No")]];
    const network = data.network && [["Trusted proxies", String(data.network.trustedProxies)], ["Allowed web origins", String(data.network.webOrigins)]];
    return node("div", { class: "stack" },
      panel(node("div", { class: "between" }, title(problems.length ? count(problems.length, "thing needs", "things need") + " attention" : "Everything checked looks healthy"),
        button("Check again", () => render())),
      quiet("Checked " + dateTime(data.serverTime) + ". Problems are listed first. The report never includes passwords, tokens, library addresses, file paths or environment values."),
      list(checks.map((check) => node("div", { class: "check-row" }, mark(check.status), node("span", {}, check.message))))),
      node("div", { class: "pair" },
        panel(title("Instance"), facts([["Runs on", data.runtime === "homelab" ? "Self-hosted server" : "Cloudflare Worker"], ["Protocol", data.protocol],
          ["Registration", policyNames[data.registration.policy] + (data.registration.chosenByAdministrator ? "" : " (server default)")], ...(origin ?? []), ...(network ?? []),
          ["Moderation token", yes(data.moderation.tokenConfigured, "Configured", "Not configured")],
          ["Blocked-word list", yes(data.moderation.blockedWordsConfigured, "Configured", "Not configured")]])),
        panel(title("Database and storage"), facts([["Schema", schema], ["Migrations applied", String(data.schema.applied.length)],
          data.schema.pending.length > 0 && ["Pending migrations", data.schema.pending.join(", ")],
          data.storage.databaseBytes != null && ["Database size", fileSize(data.storage.databaseBytes)],
          data.storage.freeBytes != null && ["Free space", fileSize(data.storage.freeBytes)],
          ["Hosted copies", data.storage.media.enabled ? count(data.storage.media.copies, "copy", "copies") + " · " + fileSize(data.storage.media.bytes) : "Not offered on this instance"]]))),
      node("div", { class: "pair" },
        panel(title("People and clubs"), facts([["Accounts", String(data.counts.accounts)], ["Administrators", String(data.counts.administrators)], ["Hosts", String(data.counts.hosts)],
          ["Members", String(data.counts.members)], ["Disabled", String(data.counts.disabled)], ["Recovery key only", String(data.counts.withoutPassword)],
          ["Clubs", String(data.counts.clubs)], ["Active sign-up invitations", String(data.counts.activeInvitations)]])),
        panel(title("Libraries"), data.catalogs.length ? list(data.catalogs.map((catalog) => node("div", {}, node("strong", {}, catalog.name), " ", badge(catalog.type),
          quiet([catalog.sharesFiles ? "Can share copies with clubs" : "Browse only", count(catalog.grantedHosts, "host") + " granted"].join(" · "))))) :
          quiet("None connected. Clubs work without one; members bring their own copies."),
        quiet("Credentials stay on the server and are never sent to a browser."))));
  }

  function maintenance(data) {
    if (data.runtime !== "homelab") {
      return panel(title("Backups and upgrades"),
        quiet("This instance runs on a hosting platform that keeps its own database. Use that platform’s export and backup tools; the commands for self-hosted servers do not apply here."));
    }
    const compose = (text) => node("details", {}, node("summary", {}, "With Docker Compose"), command(text));
    return node("div", { class: "stack" },
      panel(title("Back up"),
        quiet("Run backups on the server while the service keeps running. There is no backup button on purpose: a browser session should never copy or replace the whole database."),
        command("npm run backup -- --output <new folder>"),
        compose("docker compose exec book-club node src/homelab/maintenance.mjs backup --output /data/backups/<date>"),
        quiet("A backup holds everything the service stores, including private notes and journals, sign-in hashes and hosted book files, each with a checksum. Keep it private. It leaves out library connections, their saved credentials and .env files; keep those separately, or reconnect libraries after a restore.")),
      panel(title("Restore"),
        quiet("Restore only into a fresh location with the service stopped. The tool verifies every file and refuses to replace an existing database or a non-empty hosted-copy folder."),
        command("npm run restore -- --from <backup folder> --database <new path>"),
        quiet("Add --media-directory <path> when hosted copies live elsewhere. A backup from an older version is upgraded on the next start; one from a newer version is refused.")),
      panel(title("Before upgrading"),
        data.schema.pending.length > 0 && node("p", { class: "notice" }, "Pending migrations: " + data.schema.pending.join(", ")),
        quiet("Build the new version, then run the readiness check. It opens the database read-only, lists the migrations the build would apply and stops if the database is newer than the build."),
        command("npm run check"),
        compose("docker compose run --rm book-club node src/homelab/maintenance.mjs check"),
        quiet("Then back up and start the new version; migrations run on startup.")),
      panel(title("Security review"), list([
        node("div", {}, node("strong", {}, "Serve it over HTTPS"), quiet("Put the instance behind an HTTPS reverse proxy and set its public origin. Until then, browser sign-in works only on this computer.")),
        node("div", {}, node("strong", {}, "Keep more than one way in"), quiet("Have a second administrator, and store every administrator’s recovery key somewhere private.")),
        node("div", {}, node("strong", {}, "Keep sign-up deliberate"), quiet("Invitation-only is the default. Open registration lets anyone who can reach the address create a profile.")),
        node("div", {}, node("strong", {}, "Library credentials stay on the server"), quiet("Use read-only library accounts made for this service. Only administrators connect libraries, saved passwords and keys are never shown again, and members never give this site a library password.")),
        node("div", {}, node("strong", {}, "Treat backups as private data"), quiet("Whoever holds a backup or the server can read what it stores, including private journals and notes.")),
      ]), quiet("The checks at the top of this page show which of these the server can see for itself.")));
  }

  return { load, reminder, guide, health, maintenance, beginFirstClub, resetFirstClub, firstClub, guideHidden, clubGuide };
}

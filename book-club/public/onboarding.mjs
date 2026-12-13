export function createOnboarding(ui) {
  const { api, node, title, quiet, panel, line, input, button, form, actionRow, toast, has, day, dateTime, cover, hashParam } = ui;

  const invitation = () => ({ signup: hashParam("invite"), club: hashParam("join") });

  function pageLink(parameters) {
    const url = new URL("/", location.href);
    url.hash = new URLSearchParams(parameters).toString();
    return url.href;
  }

  // The apps only follow a link that names this server, so the origin always travels with the codes.
  function appLink(signup, club) {
    const parameters = new URLSearchParams({ origin: location.origin, ...(club ? { code: club } : {}), ...(signup ? { invitation: signup } : {}) });
    return "enve-book://club/" + (club ? "join" : "signup") + "?" + parameters;
  }

  function clubCodeFrom(text) {
    const value = text.trim();
    if (!value) return null;
    const hash = value.includes("#") ? value.slice(value.indexOf("#") + 1) : value.includes("?") ? value.slice(value.indexOf("?") + 1) : "";
    const parameters = new URLSearchParams(hash);
    return (parameters.get("join") ?? parameters.get("code") ?? value).replace(/[\s-]/gu, "").toUpperCase();
  }

  function journey(current) {
    const steps = ["Your profile", "Join the club", "Start reading"];
    return node("ol", { class: "journey", "aria-label": "Steps to join" }, steps.map((text, index) =>
      node("li", { "aria-current": index === current ? "step" : undefined, class: index < current ? "done" : undefined },
        node("span", { class: "sr-only" }, index < current ? "Done: " : index === current ? "Current step: " : ""), text)));
  }

  // The instance address is always shown, since a profile belongs to one server.
  function landingHeader(signedIn) {
    const { signup, club } = invitation();
    const invited = Boolean(signup || club);
    return node("header", {}, node("span", { class: "eyebrow" }, club ? "Club invitation" : signup ? "Sign-up invitation" : "Book club"),
      node("h1", {}, club ? "You’re invited to a book club" : signup ? "You’re invited to join" : "A place to read together"),
      quiet((invited ? "For " : "On ") + location.host),
      club && journey(signedIn ? 1 : 0));
  }

  function signupGuidance(registration, joinsInOneStep) {
    const { signup, club } = invitation();
    if (registration === "closed") return club && quiet("New profiles are closed here. If you already have one, sign in to join the club.");
    if (registration === "invite" && !signup) {
      return quiet(club ? "This club link has no sign-up invitation. New profiles here need a code from whoever runs this instance." :
        "You need a sign-up invitation code from whoever runs this instance. A club invite code comes after you have a profile.");
    }
    if (club) return quiet(joinsInOneStep ? "You’ll join the club as soon as your profile is created." : "You’ll be asked to join the club right after.");
    return registration === "invite" ? quiet("Your invitation code is filled in.") : null;
  }

  function joinPanel(me, onJoined, onSkip) {
    const { club } = invitation();
    const join = form("Join club", async (data) => {
      const name = data.get("name").trim();
      const result = await api("clubs/join", "POST", { code: data.get("code"), ...(name === me.name ? {} : { name }) });
      await onJoined(result.id);
    }, input("Club invite code", "code", { required: true, value: club, autocomplete: "off", autocapitalize: "characters" }),
    input("Name to show in this club", "name", { required: true, value: me.name, maxlength: 36, autocomplete: "nickname" }));
    return node("div", { class: "auth stack" }, landingHeader(true),
      panel(title("Join this club"),
        quiet("Signed in as " + me.name + ". Members see this name, your check-ins and anything you share. Automatic progress is a separate choice, made later."),
        actionRow(join, null, button("Not now", onSkip))));
  }

  function welcomePanel(club, { openPlan, openDiscussion, dismiss }) {
    const next = club.nextCheckpoint;
    return node("section", { class: "panel welcome", "aria-labelledby": "welcome-heading" },
      node("div", { class: "between" }, node("div", {}, node("span", { class: "eyebrow" }, "Welcome"), node("h2", { id: "welcome-heading" }, "You’re in " + club.name)),
        button("Dismiss", dismiss, { "aria-label": "Dismiss the welcome" })),
      journey(2),
      club.currentTitle ? node("div", { class: "book" }, cover({ title: club.currentTitle, author: club.currentAuthor }, { large: true }),
        node("div", {}, node("span", { class: "eyebrow" }, "Now reading"), node("strong", {}, club.currentTitle), club.currentAuthor && quiet(club.currentAuthor),
          next ? node("p", {}, "Next checkpoint: ", node("strong", {}, next.label), next.dueAt ? [", due ", node("time", { datetime: new Date(next.dueAt).toISOString() }, dateTime(next.dueAt))] : ".") :
            quiet("There is no checkpoint waiting for you."),
          line(button("See the reading plan", openPlan, { class: "primary" }), button("Open the discussion", openDiscussion)))) :
        quiet("The host hasn’t chosen a book yet. You will find it under Reading when they do."));
  }

  // Focusing the read-only field selects it, so the link can be copied by hand where the clipboard API is unavailable.
  function linkField(text, name, value) {
    const control = input(text, name, { readonly: true, value });
    const field = control.querySelector("input");
    field.addEventListener("focus", () => field.select());
    return control;
  }

  const copyButton = (text, value, done) => button(text, async () => { await navigator.clipboard.writeText(value); toast(done); });
  const copyRow = (url, app) => navigator.clipboard ?
    line(copyButton("Copy link", url, "Link copied."), copyButton("Copy link for the Enve app", app, "App link copied.")) :
    quiet("Select the link to copy it.");
  const usesText = (uses) => uses == null ? "Unlimited uses" : uses + (uses === 1 ? " use" : " uses");

  function usesFields() {
    const finite = input("Number of uses", "uses", { type: "number", min: 1, max: 100, value: 1, required: true });
    if (!has("unlimited-invitations")) return finite;
    const unlimited = input("Unlimited uses", "unlimited", { type: "checkbox" });
    unlimited.querySelector("input").addEventListener("change", (event) => { finite.querySelector("input").disabled = event.target.checked; });
    return [finite, node("div", { class: "checks" }, unlimited)];
  }

  const maxUses = (data) => data.get("unlimited") != null ? null : Number(data.get("uses"));

  function clubInvitationDetails(response, { registration, admin, revoke }) {
    const url = pageLink({ join: response.code });
    const welcome = node("div", { class: "stack" });
    const reach = registration === "open" ? "Anyone with the link can create a profile here and join in one step." :
      registration === "invite" ? "It works for people who already have a profile here. " +
        (admin ? "For someone new, create a welcome link below." : "For someone new, ask an administrator for a welcome link.") :
        "It works only for people who already have a profile here; new profiles are closed.";
    return [linkField("Club invitation link", "invite", url),
      copyRow(url, appLink(null, response.code)),
      quiet("Code " + response.code + " · Expires " + day(response.expiresAt) + ". " + reach),
      admin && registration === "invite" && node("details", {}, node("summary", {}, "Create a welcome link for someone new"),
        quiet("It signs them up and joins this club in one step, and stops working if this club invitation is revoked."),
        form("Create welcome link", async (data) => {
          const created = await api("admin/invitations", "POST", { expiresInDays: Number(data.get("days")), maxUses: maxUses(data), clubCode: response.code });
          welcome.replaceChildren(...welcomeLinks(created, response.code));
        }, input("Days until it expires", "days", { type: "number", min: 1, max: 30, value: 7, required: true }),
        usesFields()), welcome),
      line(button("Revoke invitation", revoke, { class: "danger" }))];
  }

  function welcomeLinks(created, clubCode) {
    const url = pageLink({ invite: created.code, ...(clubCode ? { join: clubCode } : {}) });
    const facts = ["Code " + created.code, "Expires " + day(created.expiresAt), usesText(created.maxUses), created.clubName && "Joins " + created.clubName];
    return [linkField(clubCode ? "Welcome link (sign-up and join)" : "Sign-up invitation link", "link", url),
      copyRow(url, appLink(created.code, clubCode)),
      quiet(facts.filter(Boolean).join(" · ") + ". Share it privately; the code isn’t shown again.")];
  }

  return { invitation, landingHeader, signupGuidance, joinPanel, welcomePanel, clubInvitationDetails, welcomeLinks, clubCodeFrom, usesFields, maxUses };
}

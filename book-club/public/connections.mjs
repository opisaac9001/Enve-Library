const typeNames = { grimmory: "Second catalog", audiobookshelf: "Audiobookshelf", opds: "OPDS catalog" };
const methods = {
  grimmory: [["password", "Username and password"], ["opds", "OPDS user"]],
  audiobookshelf: [["password", "Username and password"], ["token", "API key"]],
};
const blankDraft = () => ({ type: "grimmory", auth: "password", name: "", url: "" });
const connectSteps = ["Sign in", "Choose what to add"];

export function createConnections(ui) {
  const { api, node, title, quiet, panel, line, list, badge, input, choices, button, form, actionRow, toast, render, refocus } = ui;
  let draft = blankDraft();
  let probe = null;
  let replacing = null;

  const path = (id) => "admin/connections/" + encodeURIComponent(id);
  const typeName = (type) => typeNames[type] ?? type;

  function reset() {
    draft = blankDraft();
    probe = null;
    replacing = null;
  }

  function startOver(focus) {
    reset();
    refocus(focus);
    return render();
  }

  // Back keeps the service, name and address; secrets are never kept, so they are asked for again.
  function back() {
    probe = null;
    refocus("connection-secret", "connection-name");
    return render();
  }

  function progress(current) {
    return [node("ol", { class: "journey", "aria-label": "Steps to connect a library" }, connectSteps.map((text, index) =>
      node("li", { class: index < current ? "done" : undefined, "aria-current": index === current ? "step" : undefined },
        node("span", { class: "sr-only" }, index < current ? "Done: " : index === current ? "Current step: " : ""), text))),
    node("h3", {}, "Step " + (current + 1) + " of " + connectSteps.length + ": " + connectSteps[current])];
  }

  function connectionRow(connection) {
    const facts = [connection.url, connection.libraryName && "Library: " + connection.libraryName,
      connection.shareFiles ? "Hosts can share book files" : "Browse only"].filter(Boolean).join(" · ");
    const name = node("strong", { id: "library-connection-" + connection.id, tabindex: "-1" }, connection.name);
    if (!connection.managed) {
      return node("div", {}, name, " ", badge(typeName(connection.type)), quiet(facts),
        quiet("Set in the server’s configuration file. Change or remove it there."));
    }
    const check = node("p", { class: "quiet connection-check", role: "status" });
    return node("div", { class: "between" },
      node("div", {}, name, " ", badge(typeName(connection.type)),
        replacing?.id === connection.id && badge("Reconnecting"), quiet(facts), check),
      line(button("Test", async () => {
        check.textContent = "Checking the library…";
        try {
          await api(path(connection.id) + "/test", "POST");
          check.textContent = "The library responded successfully.";
        } catch (error) {
          if (error.status === 401) throw error;
          check.textContent = error.message + " Reconnect if the sign-in details changed, or test again when the library is back.";
        }
      }, { "aria-label": "Test the connection to " + connection.name }),
      button("Reconnect", () => {
        replacing = connection;
        probe = null;
        draft = { type: connection.type, auth: connection.type === "opds" ? "password" : connection.auth, name: connection.name, url: connection.url ?? "" };
        refocus("connection-name");
        return render();
      }, { "aria-label": "Reconnect " + connection.name }),
      button("Disconnect", async () => {
        if (!confirm("Disconnect " + connection.name + "? Hosts can no longer browse it or import new copies. Copies already shared with clubs stay.")) return;
        await api(path(connection.id), "DELETE");
        if (replacing?.id === connection.id) reset();
        await ui.refreshDiscovery();
        toast(connection.name + " disconnected.");
        await render();
      }, { class: "danger", "aria-label": "Disconnect " + connection.name })));
  }

  function connectForm() {
    const kept = (control, key) => {
      const field = control.querySelector("input");
      field.value = draft[key];
      field.addEventListener("input", () => { draft[key] = field.value; });
      return control;
    };
    const secrets = [];
    const secret = (text, name, options = {}) => {
      const control = input(text, name, { required: true, autocomplete: "off", autocapitalize: "none", spellcheck: "false", ...options });
      secrets.push(control.querySelector("input"));
      return control;
    };
    const service = choices("Service", "type", Object.entries(typeNames), draft.type, { disabled: Boolean(replacing) });
    const details = node("div", { class: "stack" });
    const credentials = node("div", { class: "stack" });
    const paintCredentials = () => {
      const { type, auth } = draft;
      secrets.length = 0;
      credentials.replaceChildren(...(type === "opds" ? [
        secret("Username (optional)", "username", { required: false }), secret("Password (optional)", "password", { type: "password", required: false }),
      ] : auth === "opds" ? [
        quiet("Enable OPDS in the second catalog and create a separate OPDS user first."),
        secret("OPDS username", "username"), secret("OPDS password", "password", { type: "password" }),
      ] : auth === "token" ? [
        quiet("Create an API key in Audiobookshelf’s settings."),
        secret("API key", "token", { type: "password" }),
      ] : [
        secret(typeName(type) + " username", "username"), secret(typeName(type) + " password", "password", { type: "password" }),
        quiet("Used for this sign-in only and never saved."),
      ]));
      secrets[0].dataset.focus = "connection-secret";
    };
    const paint = () => {
      const catalog = draft.type === "opds";
      const parts = [kept(input(catalog ? "Catalog address" : "Server address", "url", { type: "url", required: true, maxlength: 2048, autocomplete: "off",
        placeholder: catalog ? "https://books.example.com/opds" : "https://books.example.com", readonly: Boolean(replacing) }), "url")];
      if (catalog) parts.push(quiet("The full address of the OPDS feed, not just the server."));
      if (replacing) parts.push(quiet("Reconnecting keeps the service, address and sign-in method so hosts keep their access. To change them, disconnect and connect again."));
      if (!catalog) {
        const method = choices("Sign in with", "auth", methods[draft.type], draft.auth, { disabled: Boolean(replacing) });
        method.querySelector("select").addEventListener("change", (event) => { draft.auth = event.target.value; paintCredentials(); });
        parts.push(method);
      }
      details.replaceChildren(...parts);
      paintCredentials();
    };
    service.querySelector("select").addEventListener("change", (event) => {
      draft.type = event.target.value;
      draft.auth = "password";
      paint();
    });
    paint();
    return actionRow(form("Check and continue", async () => {
      const values = Object.fromEntries(secrets.map((field) => [field.name, field.value]));
      for (const field of secrets) field.value = "";
      const { type } = draft;
      const auth = type === "opds" ? "opds" : draft.auth;
      const name = draft.name.trim();
      const url = draft.url.trim();
      const open = type === "opds" && !values.username && !values.password;
      const result = await api("admin/connections/probe", "POST", { type, url, auth, ...(open ? {} : values) });
      probe = { ...result, type, auth, name, url };
      refocus("connection-confirm");
      await render();
    }, service,
    kept(input("Connection name", "name", { required: true, maxlength: 72, autocomplete: "off", placeholder: "Family library", "data-focus": "connection-name" }), "name"),
    details, credentials), null, replacing && button("Cancel", () => startOver("connection-name")));
  }

  function confirmForm() {
    const native = probe.auth !== "opds";
    const catalog = probe.type === "opds";
    const submit = replacing ? "Reconnect" : "Add library";
    const sameLibrary = replacing && probe.libraries.find(({ id }) => id === replacing.libraryID);
    const share = input("Allow hosts to share book files", "share", { type: "checkbox", checked: Boolean(replacing?.shareFiles),
      "data-focus": native ? undefined : "connection-confirm" });
    return [quiet((catalog ? "The OPDS catalog at " + probe.url + " answered." : "Signed in to " + typeName(probe.type) + " at " + probe.url + ".") +
        " Nothing is saved until you select " + submit + "."),
      actionRow(form(submit, async (data) => {
        if (!probe || new Date(probe.expiresAt).getTime() <= Date.now()) {
          probe = null;
          refocus("connection-secret", "connection-name");
          await render();
          throw new Error("The sign-in check expired after five minutes. Sign in again.");
        }
        const saved = await api("admin/connections", "POST", { probeID: probe.probeID, name: probe.name, ...(native ? { libraryID: data.get("library") } : {}),
          shareFiles: data.get("share") != null, ...(replacing ? { replaceID: replacing.id } : {}) });
        const reconnected = Boolean(replacing);
        reset();
        await ui.refreshDiscovery();
        toast(saved.name + (reconnected ? " reconnected." : " connected. Administrators can browse it now."));
        await render();
      }, native ? choices("Library", "library", probe.libraries.map(({ id, name }) => [id, name]), (sameLibrary ?? probe.libraries[0]).id, { "data-focus": "connection-confirm" }) :
        quiet(catalog ? "Everything this catalog lists is included." : "Every book this OPDS user can see is included."),
      native && replacing && quiet("Keep the same library so hosts keep their access."),
      node("div", { class: "checks" }, share),
      quiet("Off means hosts browse titles only. Sharing a copy into a club also needs the host’s own “Shares copies” permission."),
      quiet("Administrators can browse it straight away. Grant hosts access under Accounts and access.")), button("Back", back))];
  }

  async function screen() {
    const { connections } = await api("admin/connections");
    if (replacing && !connections.some(({ id }) => id === replacing.id)) reset();
    const heading = replacing ? "Reconnect " + replacing.name : "Connect a library";
    return node("div", { class: "stack" },
      panel(title("Connected libraries"),
        quiet("Only administrators see this page; hosts and members see a library’s name only. Saved passwords and keys are never shown again."),
        connections.length ? list(connections.map(connectionRow)) :
          quiet("None yet. Clubs work without one; members bring their own copies.")),
      panel(title(heading), progress(probe ? 1 : 0),
        probe ? confirmForm() : [
          quiet("Sign in to your second catalog or Audiobookshelf, or point to an OPDS catalog. The details are checked before anything is saved."),
          connectForm(),
        ]));
  }

  return { screen, reset };
}

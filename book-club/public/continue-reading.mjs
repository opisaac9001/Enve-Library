export async function continueReading(ui) {
  const { api, node, cover, day, quiet, title, has } = ui;
  if (!has("continue-reading")) return null;
  let reading;
  try {
    ({ reading } = await api("me/continue-reading"));
  } catch (error) {
    if (error.status === 401) throw error;
    return null;
  }
  if (!reading) return null;
  const verb = reading.kind === "audio" ? "listening" : "reading";
  const next = reading.nextCheckpoint;
  const heading = title("Continue " + verb);
  heading.id = "continue-reading-title";
  // The reader resumes from the saved place on its own, so the link names only the club and read.
  const href = "/reader/#" + new URLSearchParams({ club: reading.clubID, read: reading.readID });
  return node("section", { class: "panel continue-reading", "aria-labelledby": heading.id }, heading,
    node("div", { class: "book" }, cover({ title: reading.title, author: reading.author }),
      node("div", {}, node("strong", {}, reading.title),
        quiet([reading.author, reading.clubName].filter(Boolean).join(" · ")),
        reading.fraction != null && quiet(Math.floor(reading.fraction * 100) + "% through"),
        next && quiet("Next checkpoint: " + next.label + (next.dueAt == null ? "" : ", due " + day(next.dueAt))))),
    node("a", { class: "copy-download primary", href, "aria-label": "Continue " + verb + " " + reading.title + " with " + reading.clubName }, "Continue " + verb));
}

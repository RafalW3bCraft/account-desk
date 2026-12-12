// A compact multinomial Naive Bayes router for a domain with three supported jobs.
const examples = {
  onboard: [
    "onboard a client and register a portal account",
    "set up partner access confirm inbox email send introduction",
    "create and verify the new partner profile",
    "start onboarding",
  ],
  brief: [
    "prepare a call briefing and summarize the issue",
    "review account notes and delivery status",
    "read commitments and summarize the project",
    "what did we promise before the meeting",
  ],
  followup: [
    "book a follow up and schedule time",
    "reserve a calendar slot",
    "plan the next appointment",
    "schedule a followup meeting",
  ],
};
const words = (text) => text.toLowerCase().match(/[a-z]+/g) || [];
const trained = Object.fromEntries(
  Object.entries(examples).map(([k, lines]) => {
    const tokens = words(lines.join(" ")),
      count = new Map();
    for (const t of tokens) count.set(t, (count.get(t) || 0) + 1);
    return [k, { count, total: tokens.length }];
  }),
);
const vocabulary = new Set(Object.values(trained).flatMap((m) => [...m.count.keys()]));
const stop = new Set([
  "a",
  "the",
  "and",
  "up",
  "to",
  "my",
  "for",
  "an",
  "before",
  "what",
  "we",
  "did",
  "new",
  "next",
]);
export function classify(text) {
  // Registration is the prerequisite when an onboarding request also asks for a follow-up.
  if (/\b(onboard(?:ing)?|register)\b/i.test(text) && !/\b(brief(?:ing)?|review|summarize)\b/i.test(text))
    return "onboard";
  const tokens = words(text).filter((t) => vocabulary.has(t) && !stop.has(t));
  if (!tokens.length) return null;
  const ranked = Object.entries(trained)
    .map(([name, m]) => [
      name,
      tokens.reduce((n, t) => n + Math.log(((m.count.get(t) || 0) + 1) / (m.total + vocabulary.size)), 0),
    ])
    .sort((a, b) => b[1] - a[1]);
  return ranked[0][0];
}
export const clients = {
  acme: {
    name: "Acme Studio",
    short: "AS",
    color: "peach",
    contact: "Jamie Chen",
    email: "jamie@acme.example",
    project: "Partner portal rollout",
    issue: "#42",
    issueTitle: "Verify CSV export",
    note: "A validated export is due before the partner review.",
    update: "Engineering is testing the export against the sample file.",
    channel: "#acme-delivery",
  },
  north: {
    name: "Northline",
    short: "NL",
    color: "mint",
    contact: "Sam Reed",
    email: "sam@northline.example",
    project: "Workspace handover",
    issue: "#18",
    issueTitle: "Confirm workspace permissions",
    note: "Workspace permissions need sign-off before handover.",
    update: "The permission matrix is ready for review.",
    channel: "#northline-delivery",
  },
};
export const sourceNames = ["Notion", "GitHub", "Slack"];
export function sources(c) {
  return [
    { tool: "Notion", title: c.project, text: c.note },
    { tool: "GitHub", title: c.issue + " · " + c.issueTitle, text: "Open · awaiting confirmation." },
    { tool: "Slack", title: c.channel, text: c.update },
  ];
}
export function initial() {
  return {
    intent: null,
    request: "",
    portal: null,
    reference: null,
    session: false,
    mail: [],
    draft: null,
    receipts: [],
    activity: [],
    slackFailed: false,
    booking: null,
    liveDraft: null,
  };
}
export function brief(c, s) {
  return [
    c.note,
    c.issue + " remains open. " + c.update,
    s.reference ? "Portal account " + s.reference + " is verified." : "Portal access is pending.",
  ].join(" ");
}
// Only deliberate, user-facing failures may cross the HTTP boundary.
export class DeskError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}
export function fail(message, status = 409) {
  throw new DeskError(message, status);
}
export function note(s, event) {
  s.activity.unshift({ event, time: new Date().toISOString() });
  if (s.activity.length > 200) s.activity.length = 200;
}
function receipt(s, tool, detail) {
  const r = { tool, detail, id: crypto.randomUUID(), time: new Date().toISOString() };
  s.receipts.push(r);
  note(s, tool + " · " + detail);
  return r;
}
function pendingPortal(s) {
  if (s.portal?.confirmed) return;
  if (!s.portal || Date.now() >= s.portal.expires)
    fail("Confirmation expired. Request a fresh link from the portal.");
}
export function slots(now = new Date(), busy = []) {
  const start = new Date(now);
  start.setUTCMinutes(0, 0, 0);
  start.setUTCHours(start.getUTCHours() + 1);
  const result = [];
  for (let i = 0; i < 24 * 12 && result.length < 3; i++) {
    let d = new Date(+start + i * 3600000);
    if (
      d.getUTCDay() % 6 !== 0 &&
      d.getUTCHours() >= 9 &&
      d.getUTCHours() < 17 &&
      !busy.includes(d.toISOString())
    )
      result.push(d.toISOString());
  }
  return result;
}
export function act(s, client, action, data = {}, busy = []) {
  if (!Object.hasOwn(clients, client)) fail("Choose a valid client.", 404);
  const c = clients[client];
  switch (action) {
    case "plan": {
      if (typeof data.prompt !== "string" || data.prompt.length > 600)
        fail("Enter a request of up to 600 characters.", 422);
      const prompt = data.prompt.trim();
      // Never silently apply a request naming another known account.
      const normalized = " " + words(prompt).join(" ") + " ";
      for (const [id, other] of Object.entries(clients)) {
        if (id === client) continue;
        const aliases = [other.name, other.name.split(" ")[0], other.contact, other.email];
        if (aliases.some((name) => normalized.includes(" " + words(name).join(" ") + " ")))
          fail("This request mentions " + other.name + ". Select that client or update the request.", 422);
      }
      const intent = classify(prompt);
      if (!intent) fail("Try asking to onboard a client, prepare a brief, or book a follow-up.", 422);
      s.intent = intent;
      s.request = prompt;
      note(s, "Planned " + intent + " workflow");
      break;
    }
    case "register": {
      if (s.intent !== "onboard") fail("Start an onboarding plan first.");
      if (s.portal?.confirmed) fail("Use the returning-user sign-in form.");
      if (s.portal && s.portal.expires > Date.now()) break;
      const token = crypto.randomUUID();
      s.portal = { token, expires: Date.now() + 15 * 60000, confirmed: false };
      s.mail = s.mail.filter((m) => m.kind !== "verification");
      s.mail.push({
        kind: "verification",
        to: "manager@desk.example",
        from: "access@portal.example",
        subject: "Confirm " + c.name + " portal access",
        token,
      });
      note(s, "Registration submitted to the demo portal");
      break;
    }
    case "signout": {
      if (!s.portal?.confirmed || !s.session) fail("No signed-in profile.");
      s.session = false;
      note(s, "Signed out of demo portal");
      break;
    }
    case "login": {
      if (!s.portal?.confirmed || s.session) fail("No returning sign-in needed.");
      if (s.mail.some((m) => m.kind === "login" && m.expires > Date.now())) break;
      s.mail = s.mail.filter((m) => m.kind !== "login");
      s.mail.push({
        kind: "login",
        to: "manager@desk.example",
        from: "access@portal.example",
        subject: "Sign in to " + c.name,
        token: crypto.randomUUID(),
        expires: Date.now() + 15 * 60000,
      });
      note(s, "Requested returning-user sign-in email");
      break;
    }
    case "confirm-login": {
      const msg = s.mail.find(
        (m) =>
          m.kind === "login" &&
          m.to === "manager@desk.example" &&
          m.from === "access@portal.example" &&
          m.token === data.token &&
          m.expires > Date.now(),
      );
      if (!msg || !s.portal?.confirmed) fail("Sign-in request expired or did not match.");
      s.session = true;
      s.mail = s.mail.filter((m) => m !== msg);
      note(s, "Returning user signed in");
      break;
    }
    case "verify": {
      if (!s.portal || s.portal.confirmed) fail("No pending registration.");
      pendingPortal(s);
      const msg = s.mail.find(
        (m) =>
          m.kind === "verification" &&
          m.token === data.token &&
          m.to === "manager@desk.example" &&
          m.from === "access@portal.example",
      );
      if (!msg || s.portal.token !== data.token)
        fail("The verification message does not match this registration.");
      s.portal = { confirmed: true };
      s.session = true;
      s.reference = (client + "-" + crypto.randomUUID().slice(0, 8)).toUpperCase();
      s.mail = s.mail.filter((m) => m !== msg);
      receipt(s, "Portal", "Verified " + s.reference);
      break;
    }
    case "profile": {
      if (!s.session || !s.reference) fail("Sign into the demo portal first.");
      if (s.portal.profile === c.project) break;
      s.portal.profile = c.project;
      receipt(s, "Portal", "Saved profile · " + c.project);
      break;
    }
    case "draft": {
      if (!s.portal?.profile) fail("Verify and save the portal profile first.");
      if (!s.draft) {
        s.draft = {
          to: c.email,
          subject: c.name + " onboarding update",
          body:
            "Hi " +
            c.contact.split(" ")[0] +
            ",\n\nYour partner portal is ready. Your account reference is " +
            s.reference +
            ". " +
            c.issueTitle +
            " is still open. I’ll follow up after the team confirms the result.\n\nAlex",
          v: 1,
        };
        note(s, "Prepared email for review");
      }
      break;
    }
    case "edit": {
      if (!s.draft || s.draft.sent || data.v !== s.draft.v)
        fail("Draft changed. Refresh and review it again.");
      if (typeof data.body !== "string") fail("Enter the message as text.", 422);
      const body = data.body.trim();
      if (!body || body.length > 4000) fail("Enter 1–4,000 characters.", 422);
      if (s.draft.body === body) break;
      s.draft.body = body;
      s.draft.v++;
      note(s, "Saved revised draft");
      break;
    }
    case "send": {
      if (!s.draft || data.v !== s.draft.v) fail("Review the latest draft before sending.");
      if (s.draft.sent) break;
      const r = receipt(s, "Mail", "Delivered to " + c.email);
      s.draft.sent = r.id;
      s.mail.push({ kind: "delivery", id: r.id, to: c.email, subject: s.draft.subject, body: s.draft.body });
      break;
    }
    case "sync": {
      if (!s.draft?.sent) fail("Deliver the reviewed email first.");
      for (const name of ["Notion", "GitHub", "Slack"]) {
        if (s.receipts.some((r) => r.tool === name)) continue;
        if (name === "Slack" && !s.slackFailed) {
          s.slackFailed = true;
          note(s, "Slack · simulated service interruption");
          break;
        }
        receipt(
          s,
          name,
          name === "Slack"
            ? "Posted to " + c.channel
            : name === "GitHub"
              ? "Added handoff note to " + c.issue
              : "Appended reference " + s.reference,
        );
      }
      break;
    }
    case "book": {
      if (!s.intent) fail("Start a plan first.");
      if (typeof data.slot !== "string") fail("Choose a time.", 422);
      if (s.booking === data.slot) break;
      if (s.booking) fail("A follow-up is already booked. Review the existing event.");
      if (!slots(new Date(), busy).includes(data.slot))
        fail("This time is no longer available. Refresh and choose another slot.");
      s.booking = data.slot;
      receipt(s, "Calendar", "Reserved 30 minutes · " + data.slot);
      break;
    }
    default:
      fail("Unknown action.", 404);
  }
}

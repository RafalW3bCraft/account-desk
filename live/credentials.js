// Recognizable formats are a last line of defense against a misplaced token.
// A match never establishes validity, ownership or permission to use it.
const formats = [
  [/^nvapi-/i, "NVIDIA"],
  [/^(?:gh[pousr]|github_pat)_/i, "GitHub"],
  [/^ya29\./i, "Google"],
  [/^xox[bpars]-/i, "Slack"],
  [/^(?:ntn_|secret_)/i, "Notion"],
];

export function credentialProblem(value, destination) {
  if (/\s/.test(value))
    return "Enter only the token or key, without spaces or a Bearer prefix.";
  for (const [format, provider] of formats) {
    if (format.test(value) && provider !== destination)
      return "Check the " + provider + " credential and its destination.";
  }
  if (/^wk_live_/i.test(value))
    return "Wellknown directory searches do not require a personal key.";
  if (/^sk[-_]/i.test(value) && destination === "GitHub")
    return "Use a GitHub token for this destination.";
  return "";
}

// Also screen free text and tool arguments independently of the applied key.
export const credentialInText =
  /(?:nvapi-|wk_live_|ya29\.|(?:gh[pousr]|github_pat)_[a-z0-9_]{15,}|\bsk[-_][\w-]{12,}|xox[bpars]-|(?:ntn_|secret_)[\w-]{20,}|Bearer\s+[a-z0-9._-]{8,})/i;

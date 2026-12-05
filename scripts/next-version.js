// Prints the next release version, worked out from commit prefixes since the
// last vX.Y.Z tag: any feat: bumps the minor version, otherwise any fix: bumps
// the patch. Prints nothing when there is nothing to release.
// With --notes, prints the release notes for those commits instead.
const { execFileSync } = require("child_process");

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function commitType(subject) {
  const match = subject.match(/^(\w+)(\([^)]*\))?!?:/);
  return match ? match[1] : "";
}

const lastTag = git(["tag", "--list", "v*", "--sort=-v:refname"])
  .split("\n")
  .find((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
if (!lastTag) {
  throw new Error("No vX.Y.Z tag to release from");
}

const subjects = git(["log", "--no-merges", "--format=%s", lastTag + "..HEAD"])
  .split("\n")
  .filter(Boolean);
const releasable = subjects.filter((subject) => ["feat", "fix"].includes(commitType(subject)));

if (process.argv.includes("--notes")) {
  console.log(releasable.map((subject) => "- " + subject).join("\n"));
  console.log("\nInstall: IINA → Plugins → Install from GitHub → `Kuameh/traktina`.");
  console.log("\nTraktina (Trakt for IINA) uses Trakt but is not endorsed or certified by Trakt.");
  process.exit(0);
}

let [major, minor, patch] = lastTag.slice(1).split(".").map(Number);
if (releasable.some((subject) => commitType(subject) === "feat")) {
  minor += 1;
  patch = 0;
} else if (releasable.length) {
  patch += 1;
} else {
  process.exit(0);
}
console.log([major, minor, patch].join("."));

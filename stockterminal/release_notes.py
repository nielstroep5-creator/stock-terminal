"""Release notes: from CHANGELOG.md to the GitHub release, and from the release back to the update pop-up.

    python -m stockterminal.release_notes 1.3.0 > notes.md     # the build (.github/workflows/build-app.yml)

CHANGELOG.md keeps short lines (wrapped at about 120 characters, continued with two spaces). On GitHub a wrapped
line shows as a broken sentence, so the release gets each note on one line, grouped under the section's own
"### Highlights / Improved / Fixed" headings when it has them, followed by how to install. The update pop-up
shows only the highlights (or the first notes) as plain text, with a link to the full notes.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

INSTALL = """
### How to install
- **Windows 10/11:** download `Stock-Terminal-Setup-*.exe` below and run it. If Windows SmartScreen warns, click "More info" and "Run anyway" (the app is not signed).
- **Mac (Apple chip, M1 or newer; no Intel Macs):** download `Stock-Terminal-*-mac.zip`, unzip it and drag Stock Terminal to Applications. The first time macOS says it cannot check the app: open System Settings > Privacy & Security, scroll down and click "Open Anyway" (the app is not signed).
- **Already installed?** On Windows the app updates itself (Settings > About > Update now). On a Mac it tells you a new version is out: download it here and replace the app. Your data and settings stay where they are.
- Download page: https://nielstroep5-creator.github.io/stock-terminal/
- SHA256SUMS.txt lists the checksum of each download, to check the file you got is the one this build made.
"""


def section(text, version):
    """The lines under "## <version>" (a test version 1.3.0-rc1 uses the notes of 1.3.0)."""
    base = version.split("-")[0]
    out, on = [], False
    for line in text.splitlines():
        if line.startswith("## "):
            if on:
                break
            on = bool(re.match(rf"## {re.escape(base)}( |$)", line))
            continue
        if on:
            out.append(line)
    return "\n".join(out).strip("\n")


def unwrap(md):
    """Each note on one line: a line that starts with two spaces goes on the note above it."""
    out = []
    for line in md.splitlines():
        if line.startswith("  ") and line.strip() and out and out[-1].lstrip().startswith("- "):
            out[-1] += " " + line.strip()
        else:
            out.append(line.rstrip())
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def items(md):
    """[(heading or "", note)] of a section or a release body, in order."""
    out, head = [], ""
    for line in unwrap(md).splitlines():
        if line.startswith("#"):
            head = line.lstrip("#").strip()
        elif line.startswith("- "):
            out.append((head, line[2:].strip()))
    return out


def plain(note):
    """A note without markdown: **bold**, `code` and [links](url) become their text."""
    note = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", note)
    return re.sub(r"\*\*|__|`", "", note)


def highlights(body, n=8):
    """(notes, how many there are in all) for the update pop-up: the Highlights when the release has them, else the
    first notes; never the install help."""
    notes = [(h, t) for h, t in items(body or "") if h.lower() != "how to install"]
    top = [t for h, t in notes if h.lower() == "highlights"] or [t for _, t in notes]
    return [plain(t) for t in top[:n]], len(notes)


def release_body(version, changelog=None):
    text = changelog if changelog is not None else (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    notes = unwrap(section(text, version)) or f"Stock Terminal {version}"
    return notes + "\n" + INSTALL


def all_releases(changelog=None):
    """Parse CHANGELOG.md into [{version, date, groups: [{heading, items: [str]}]}], newest first."""
    text = changelog if changelog is not None else (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    releases, cur, group = [], None, None
    for line in unwrap(text).splitlines():
        if line.startswith("## "):
            m = re.match(r"##\s+(\S+)(?:\s*\(([^)]+)\))?", line)
            if not m:
                continue
            cur = dict(version=m.group(1), date=m.group(2) or "", groups=[])
            releases.append(cur)
            group = None
        elif cur is not None and line.startswith("### "):
            group = dict(heading=line[4:].strip(), items=[])
            cur["groups"].append(group)
        elif cur is not None and re.match(r"^\*\*[^*]+\*\*$", line.strip()):
            group = dict(heading=line.strip().strip("*").strip(), items=[])
            cur["groups"].append(group)
        elif cur is not None and line.startswith("- "):
            if group is None:
                group = dict(heading="", items=[])
                cur["groups"].append(group)
            group["items"].append(plain(line[2:].strip()))
    return [r for r in releases if any(g["items"] for g in r["groups"])]


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    print(release_body(sys.argv[1]))

#!/usr/bin/env python3
"""Static precheck of an upstream CLI release against the text AgEnD's detectors match on.

    python3 -I scripts/manual/cli-upstream-precheck/precheck.py <backend> <old> <new>

<old> and <new> are what check-cli-versions.sh --download fetched (or a host install): a native binary, an npm
.tgz, a .tar.gz, a .zip, a gzip file, or a directory of any of those. Every regular file inside is read as bytes —
archives are read in memory, member by member, nothing is extracted to disk and nothing is ever executed. This file
imports only the standard library modules that read files and parse text (a test holds the exact list), so running
it cannot start a CLI or reach the network.

For each literal of the backend in manifest.json (generated from src/: build-manifest.ts) it counts the occurrences
in both artifacts, then looks for prompt-like strings that only the new artifact has. The last line is the verdict:

    PRECHECK: MAJOR | LOOK | NONE

MAJOR  (M-4652) a literal that the old artifact has is missing from the new one (its count drops to 0); or a dialog- or
       option-set-shaped string ("Do you want …?", "Yes, …", "(y/n)", "1. Yes", "Enter to confirm", "Esc to …") that
       the old artifact holds nowhere as a whole string (set-based, position-free: an old string beside a new neighbour
       is not new); or the old artifact shows too few of the backend's literals for this check to see the CLI at all;
       or either artifact could not be read in full (unreadable, too large, a broken archive or gzip); or the run
       failed. Never NONE by omission.
LOOK   counts changed, a literal appeared, or new prompt-like strings that are old strings beside new neighbours or not
       dialog-shaped (retry, rate-limit, resume wording): printed with their bytes and hints for a quick look.
NONE   nothing of the above.

A native binary keeps its strings side by side with no separator, so two strings may be read as one. A "new" string
that is one half of such an old pair (cut at a string boundary), whose other half is still somewhere in the new
artifact, carries a hint that only the string order may have changed (#1636); a string the old release holds whole,
now beside a new neighbour, carries one too. Both are LOOK unless the string is dialog-shaped and new (M-4652).

A hit with a run of two or more spaces inside it may be two pooled strings read as one. It stays what it is (the
annotation never changes the verdict or BASIS), and the run lists it under POSSIBLE NEIGHBOUR REORDERS with how often each
part occurs alone in both releases, so a quick look starts from the evidence (kiro-cli 2.35.1 → 2.36.0: "Kiro rate
limit reached:" now before "    q login", each part once in each release; #2883: spaces prove no boundary).
"""
import bisect
import io
import json
import os
import re
import sys
import tarfile
import zipfile
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_MEMBER = 1 << 30                 # one file or archive member, decompressed: at most this many bytes (1 GiB)
NEAR = 600                           # bytes: a new prompt this close to a known literal is on that literal's surface
MIN_COVERAGE = 3                     # fewer literals than this found in the old artifact: it cannot be checked
CHUNK = 1 << 20

TEXT = rb"[^\x00-\x1f\"'`\\]"        # a character inside a string: no control character, quote or backslash
# A short action question can follow an explanation in the same string. Stop at sentence boundaries
# so advice ("Sign in now. Need help?") cannot borrow the next sentence's question mark.
ACTION_QUESTION = (r"(?:Sign in [A-Za-z0-9][A-Za-z0-9 _-]{0,60}|[A-Z][a-z-]{1,20}(?: [A-Za-z-]{1,20}){0,5} now)\?"
                   r"(?: *\((?:y/n|Y/n|y/N|yes/no)\))?")
ACTION_RE = re.compile(ACTION_QUESTION)
PROMPTS = [
    ACTION_QUESTION.encode("ascii"),
    rb"Do you want (?:to )?" + TEXT + rb"{2,120}?\?",
    rb"Would you like (?:to )?" + TEXT + rb"{2,120}?\?",
    rb"Are you sure" + TEXT + rb"{0,120}?\?",
    rb"(?:Press|press|Hit|hit) (?:Enter|enter|Esc|esc|Escape|Tab|tab|Space|space|[Cc]trl\+[A-Za-z]|[A-Za-z0-9])(?: again)? to " + TEXT + rb"{2,60}",
    rb"(?:Allow|Approve|Trust|Accept|Deny|Reject|Grant) " + TEXT + rb"{2,100}?\?",
    # the question with it ("(y/n)" alone is under 12 characters); no format verb or identifier in it ("%vsshconfig(yes/no)")
    rb"[A-Z][a-z ]" + rb"[^\x00-\x1f\"'`\\%_]{1,100}?\((?:y/n|Y/n|y/N|yes/no)\)",
    rb"Yes, (?:and |allow|I trust|I accept|proceed|continue|don't ask)" + TEXT + rb"{0,60}",
    rb"No, (?:and |exit|cancel|tell|keep)" + TEXT + rb"{0,60}",
    rb"(?:[Ee]sc|[Cc]trl\+[Cc]) to (?:interrupt|cancel|exit|go back)",
    rb"[Rr]etrying in " + TEXT + rb"{1,40}",
    rb"(?:[Rr]ate limit(?:ed)?|[Uu]sage limit) " + TEXT + rb"{2,80}",
    rb"(?:[Rr]esume|[Cc]ontinue) (?:this |the |from |previous )" + TEXT + rb"{2,80}",
    # M-4652: option sets and their key hints ("1. Yes" … "2. No", "Enter to confirm · Esc to cancel", "↑/↓ to choose").
    rb"[1-9]\. (?:Yes|No)\b" + TEXT + rb"{0,60}",
    rb"(?:[Ee]nter|[Rr]eturn) to (?:confirm|select|choose|continue|submit|approve)" + TEXT + rb"{0,60}",
    rb"(?:[Ee]sc|[Ee]scape) to (?:decline|reject|deny|close|skip)" + TEXT + rb"{0,40}",
    rb"(?:\xe2\x86\x91\xe2\x86\x93|\xe2\x86\x91/\xe2\x86\x93) to (?:choose|select|navigate|move)" + TEXT + rb"{0,40}",
]
# M-4652: the shapes of a dialog or an option set — a question to the person, an option label, a key hint. A prompt-like
# string of this shape that the old release has nowhere (set-based, position-free) is MAJOR; retry, rate-limit and
# resume/continue wording is prompt-like but not a dialog by itself (LOOK) unless it asks a question.
DIALOG_RE = re.compile(ACTION_QUESTION + r"|(?:[Dd]o you want|[Ww]ould you like|[Aa]re you sure|(?:[Rr]esume|[Cc]ontinue) [^?]{2,80}\?|(?:Allow|Approve|Trust|Accept|Deny|Reject|Grant) [^?]{2,100}\?"
                       r"|\((?:y/n|Y/n|y/N|yes/no)\)|Yes, |No, |[1-9]\. (?:Yes|No)\b|(?:Press|press|Hit|hit) \S+(?: again)? to "
                       r"|(?:[Ee]nter|[Rr]eturn) to |(?:[Ee]sc|[Ee]scape|[Cc]trl\+[Cc]) to |\u2191(?:/)?\u2193 to )")
# M-4652 (kiro-cli 3.11.0): a detector literal's words in order, with short gaps, in a string the old release does not
# have: the CLI reworded the text a matcher reads ("Enter Start URL" → "Enter your work email or start URL") while an
# old copy kept the literal's count above 0. Only literals of three words or more on these surfaces are followed.
VARIANT_SURFACES = {"dialog", "approval", "trust", "onboarding", "resume"}
VARIANT_MIN_WORDS = 3
VARIANT_GAP = 24                     # characters between two of the literal's words, at most
WORD_RE = re.compile(r"[A-Za-z0-9]+")
MIN_HEAD = 8                         # bytes: a head shorter than this is no evidence that an old string is the same
PROMPT_RE = re.compile(b"|".join(b"(?:" + p + b")" for p in PROMPTS))
# UTF-16LE text: anchored on ASCII code units (xx 00), with short stretches of other BMP characters between them
# ("share 私密 credentials"); plain UTF-8 text never matches (it has no 00 bytes).
UTF16_RUN_RE = re.compile(rb"(?:[\x20-\x7e]\x00){4,}(?:(?:[\x00-\xff][\x01-\xd7\xe0-\xff]|[\xa0-\xff]\x00){1,16}(?:[\x20-\x7e]\x00){2,})*")
QUIET_SURFACES = {"other"}           # a new prompt near only these does not make the release MAJOR
INTERP_RE = re.compile(r"\$\{[^}]*\}?")
CUT_RE = re.compile(r"[\x00-\x1f\x7f�].*", re.S)
# A Bun/JSC string table: each entry is followed by the next one's 4-byte length, high byte 0x80. When that length's
# low byte is printable it reads as the string's last character ("…allow access to 9" + "\x00\x00\x80").
BUN_HEADER = b"\x00\x00\x80"
# Markdown emphasis: a hint for the auditor that a string may be embedded documentation — never an exemption.
MARKDOWN_RE = re.compile(r"\*\*")
# Bundled CHANGELOG text (M-4125): claude 2.1.335 embeds its release notes as JS strings, one bullet per backslash-n
# escape ("…\n- [VSCode] Fixed the usage limit banner …"). A prompt-like sentence on such a bullet line is a release
# note, not a dialog, when all three hold: the bullet starts a line (after an actual line ending); no quote, backslash or
# control character lies between the bullet and the sentence; and the line before it is a complete bullet line too, the
# two separated by an actual line ending (release-note context, so a stray "- [Surface] Fixed ..." inside runtime text,
# or one after a NUL or other control, is still a prompt).
CHANGELOG_VERB = r"(?:Fixed|Added|Improved|Changed|Removed|Reverted|Updated|Renamed|Restored|Stopped|Made)"
CHANGELOG_HEAD_RE = re.compile(r"- \[[A-Za-z][A-Za-z0-9 ._/+-]{0,30}\] " + CHANGELOG_VERB + r"\b")
CHANGELOG_LINE_RE = re.compile(CHANGELOG_HEAD_RE.pattern + r"[^\x00-\x1f\"'`\\]*\Z")
LINE_END_RE = re.compile(r"\r\n|\\r\\n|\\n|\n")   # an actual line ending: CRLF (one), its escapes, or a newline; NUL and other controls are none
CHANGELOG_WINDOW = 400                             # decoded characters before a prompt-like string, in UTF-8 and UTF-16LE alike


class Incomplete(Exception):
    """A part of an artifact could not be read in full: the scan cannot vouch for it."""


def fail(msg, code=3):
    print("error: " + msg, file=sys.stderr)
    print("REASON: the precheck could not run: " + msg)
    print("BASIS: hard=1; hinted=0")
    print("PRECHECK: MAJOR")
    sys.exit(code)


def normalize(raw):
    """A prompt-like string as compared across releases: minified names inside ${…} do not count, nor what runs on
    past the string's end (a control character or undecodable byte). Nothing else is cut: a string that differs is a
    new string (what it may be is only hinted, never exempted)."""
    text = CUT_RE.sub("", raw.decode("utf-8", "replace"))
    text = INTERP_RE.sub("${}", text)
    return " ".join(text.split()).strip()


def boundaries(text):
    """Where a native binary may have joined two strings with no separator: after sentence punctuation, or where a word
    that starts in lower case runs into an upper-case letter ("proceednDo", "errorCompaction" — never "OpenAI" or
    "GitHub", whose word starts in upper case)."""
    out = []
    for i in range(1, len(text)):
        if text[i - 1] in ".?!:":
            out.append(i)
        elif text[i].isupper() and i >= 3 and text[i - 3:i].isalpha() and text[i - 3:i].islower():
            word = text[:i].rsplit(" ", 1)[-1]
            if not any(ch.isupper() for ch in word):
                out.append(i)
    return out


def read_bounded(fh, limit, what):
    """Read a stream, refusing more than `limit` bytes (never reads past limit + 1)."""
    data = fh.read(limit + 1)
    if len(data) > limit:
        raise Incomplete("%s: more than %d bytes" % (what, limit))
    return data


def gunzip_all(fh, limit, what):
    """A gzip file's decompressed bytes: every member (RFC 1952 §2.2) with its CRC and length checked by zlib at its end,
    all of it within `limit` bytes (refused while expanding, never expanded in full first). A truncated or broken stream
    is refused; after the last member only zero padding may follow."""
    out, total = [], 0
    d = zlib.decompressobj(16 + zlib.MAX_WBITS)
    member_open = True
    try:
        while True:
            chunk = fh.read(CHUNK)
            if not chunk:
                if member_open:
                    raise Incomplete("%s: truncated gzip" % what)
                return b"".join(out)
            data = chunk
            while data:
                if not member_open:
                    if data[:2] == b"\x1f\x8b":            # the next member
                        d = zlib.decompressobj(16 + zlib.MAX_WBITS)
                        member_open = True
                    elif data.strip(b"\x00") == b"":
                        break                               # zero padding after the last member
                    else:
                        raise Incomplete("%s: data after the gzip stream" % what)
                piece = d.decompress(data, CHUNK)
                while True:
                    total += len(piece)
                    if total > limit:
                        raise Incomplete("%s: decompresses to more than %d bytes" % (what, limit))
                    out.append(piece)
                    if d.eof or not d.unconsumed_tail:
                        break
                    piece = d.decompress(d.unconsumed_tail, CHUNK)
                if d.eof:
                    member_open = False
                    data = d.unused_data
                else:
                    data = b""
    except zlib.error as e:
        raise Incomplete("%s: broken gzip (%s)" % (what, e))


def is_tar(block):
    return len(block) >= 262 and block[257:262] == b"ustar"


def tar_members(tar, data, name, limit):
    """Every regular member of a tar read from `data`; then what follows the last header must be zero blocks (a corrupt
    header otherwise ends the listing early, without an error)."""
    try:
        for m in tar:
            if not m.isreg():
                continue
            if m.size > limit:
                raise Incomplete("%s!%s: larger than %d bytes" % (name, m.name, limit))
            fh = tar.extractfile(m)
            if fh is None:
                raise Incomplete("%s!%s: cannot be read" % (name, m.name))
            body = read_bounded(fh, limit, name + "!" + m.name)
            if len(body) != m.size:
                raise Incomplete("%s!%s: truncated member" % (name, m.name))
            yield name + "!" + m.name, body
        if data[tar.offset:].strip(b"\x00"):
            raise Incomplete("%s: data after the last readable tar header (a corrupt header?)" % name)
    except tarfile.TarError as e:
        raise Incomplete("%s: broken tar (%s)" % (name, e))


def blobs(path, limit, issues, notes):
    """(name, bytes) for every regular file in `path`: a file, an archive (read in memory), or a directory. What cannot be
    read in full goes to `issues` (the verdict is then MAJOR); links that are not followed go to `notes`."""
    if os.path.islink(path):
        fail("not following a symlink: " + path)
    if os.path.isdir(path):
        def onerror(err):
            issues.append("cannot list %s (%s)" % (err.filename, err.strerror))
        for root, dirs, files in os.walk(path, followlinks=False, onerror=onerror):
            dirs.sort()
            for d in dirs:
                if os.path.islink(os.path.join(root, d)):
                    notes.append("link not followed: " + os.path.relpath(os.path.join(root, d), path))
            for f in sorted(files):
                p = os.path.join(root, f)
                rel = os.path.relpath(p, path)
                if os.path.islink(p):
                    notes.append("link not followed: " + rel)
                    continue
                if not os.path.isfile(p):
                    continue
                for item in file_blobs(p, rel, limit, issues):
                    yield item
    elif os.path.isfile(path):
        for item in file_blobs(path, os.path.basename(path), limit, issues):
            yield item
    else:
        fail("no such file or directory: " + path)


def file_blobs(p, name, limit, issues):
    """A file's blobs. A gzip, zip or tar file (by its magic bytes) is read as one, strictly: a broken one is never
    read as raw bytes instead."""
    try:
        if os.path.getsize(p) > limit:
            raise Incomplete("%s: larger than %d bytes" % (name, limit))
        with open(p, "rb") as fh:
            head = fh.read(512)
            fh.seek(0)
            if head[:2] == b"\x1f\x8b":
                data = gunzip_all(fh, limit, name)             # every member, every CRC, within the bound
                if is_tar(data[:512]):
                    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as tar:
                        for item in tar_members(tar, data, name, limit):
                            yield item
                else:
                    yield name, data
                return
            if head[:4] == b"PK\x03\x04":
                if not zipfile.is_zipfile(p):
                    raise Incomplete("%s: broken zip" % name)
                with zipfile.ZipFile(p) as zf:
                    for info in zf.infolist():
                        if info.is_dir():
                            continue
                        if info.file_size > limit:
                            raise Incomplete("%s!%s: larger than %d bytes" % (name, info.filename, limit))
                        with zf.open(info) as member:
                            yield name + "!" + info.filename, read_bounded(member, limit, name + "!" + info.filename)
                return
            if is_tar(head):
                data = read_bounded(fh, limit, name)
                with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as tar:
                    for item in tar_members(tar, data, name, limit):
                        yield item
                return
            yield name, read_bounded(fh, limit, name)
    except Incomplete as e:
        issues.append(str(e))
    except (OSError, EOFError, tarfile.TarError, zipfile.BadZipFile, zlib.error, RuntimeError) as e:
        issues.append("%s: %s" % (name, e))


def forms(text):
    """The byte forms a literal may take in an artifact: UTF-8, UTF-16LE, and JSON-escaped (minified JS)."""
    out = [text.encode("utf-8"), text.encode("utf-16-le")]
    esc = json.dumps(text)[1:-1].encode("ascii")
    if esc not in out:
        out.append(esc)
    return out


def is_changelog_line(before):
    """True when `before`, the decoded text up to a prompt-like string (CHANGELOG_WINDOW characters at most), reads as a
    bundled release note (M-4125): two complete bullet lines, each starting after an actual line ending, the second one
    holding the sentence. The first must be a complete line too (no quote, backslash or control character). A window edge
    or a NUL is no line ending."""
    ends = list(LINE_END_RE.finditer(before))
    if len(ends) < 2:
        return False
    cur, prev = ends[-1], ends[-2]
    if CHANGELOG_LINE_RE.match(before[cur.end():]) is None:
        return False
    return CHANGELOG_LINE_RE.match(before[prev.end():cur.start()]) is not None


NUMBERED_OPTION = re.compile(r"^\d+\. ")


def numbered_option(text):
    """Whether a literal starts with an option number ("3. Stay"). The CLI draws that number at run time; it is never
    stored next to its label, so the literal is only ever "found" inside other text."""
    return bool(NUMBERED_OPTION.match(text))


def hits(data, f, numbered):
    """Offsets of the byte form `f` in `data`. For a numbered option literal, a hit right after a digit or a dot is the
    tail of something else (M-5007: 2.1.353's "… than 2.1.353. Staying on 2.1.353." holds "3. Stay"), never the row."""
    unit = 2 if len(f) >= 2 and f[1:2] == b"\x00" else 1
    at = data.find(f)
    while at >= 0:
        prev = data[at - unit:at] if at >= unit else b""
        if not (numbered and prev and prev.decode("utf-16-le" if unit == 2 else "latin-1", "replace") in "0123456789."):
            yield at
        at = data.find(f, at + 1)


def present(data, fs, numbered):
    """Whether any of a literal's byte forms occurs in `data` (as `hits` counts it)."""
    return any(next(hits(data, f, numbered), None) is not None for f in fs)


def prompt_matches(data):
    """(start, end, raw bytes) of every prompt-like string, in UTF-8 and in UTF-16LE text; start and end are byte
    offsets in `data` (for UTF-16, of the code units themselves). A sentence on a bundled CHANGELOG bullet is no prompt
    and is skipped (M-4125)."""
    for m in PROMPT_RE.finditer(data):
        before = data[max(0, m.start() - 4 * CHANGELOG_WINDOW):m.start()].decode("utf-8", "replace")
        if is_changelog_line(before[-CHANGELOG_WINDOW:]):      # 4 bytes a character at most: 400 characters are in it
            continue
        raw = m.group(0)
        if data[m.end():m.end() + 3] == BUN_HEADER and len(raw) > 1:
            raw = raw[:-1]                 # the next entry's length byte, not part of the string
        yield m.start(), m.end(), raw
    for run in UTF16_RUN_RE.finditer(data):
        text = run.group(0).decode("utf-16-le", "replace")
        u8 = text.encode("utf-8", "replace")
        for m in PROMPT_RE.finditer(u8):
            c0 = len(u8[:m.start()].decode("utf-8", "ignore"))
            c1 = len(u8[:m.end()].decode("utf-8", "ignore"))
            # the decoded text before this run, aligned to its code units, so a bullet's line can start in an earlier run
            lead = data[max(0, run.start() - 2 * 4 * CHANGELOG_WINDOW):run.start()]
            if len(lead) % 2:
                lead = lead[1:]
            if is_changelog_line((lead.decode("utf-16-le", "replace") + text[:c0])[-CHANGELOG_WINDOW:]):
                continue
            yield run.start() + len(text[:c0].encode("utf-16-le")), run.start() + len(text[:c1].encode("utf-16-le")), m.group(0)


# Where an indented pooled string may begin inside a hit: a run of two or more spaces (its own indent).
POOL_JOIN_RE = re.compile(rb" {2,}")


def pool_parts(raw):
    """The parts of a hit cut where a run of two or more spaces begins (normalized, indent dropped), or None when it has
    no such run. Evidence for the auditor only: the verdict never depends on it."""
    raw = raw.rstrip(b" ")
    cuts = [m.start() for m in POOL_JOIN_RE.finditer(raw) if m.start() > 0]
    if not cuts:
        return None
    parts = [normalize(raw[a:b]) for a, b in zip([0] + cuts, cuts + [len(raw)])]
    return parts if all(parts) else None


def fragment_counts(path, texts, limit):
    """How often each of `texts` occurs in the artifact, in any of a literal's byte forms (a second read, only when
    needed)."""
    want = {t: forms(t) for t in texts}
    counts = dict.fromkeys(texts, 0)
    for _, data in blobs(path, limit, [], []):
        for t, fs in want.items():
            counts[t] += sum(sum(1 for _ in hits(data, f, numbered_option(t))) for f in fs)
    return counts


def scan(path, literals, want_offsets, limit, joins=None):
    """Counts per literal, prompt-like strings (→ the literals they sit near), and what could not be read. `joins`, when
    given, collects for each prompt-like string the parts it splits into at a plain pool join (pool_parts)."""
    counts = [0] * len(literals)
    prompts = {}
    files = 0
    size = 0
    issues, notes = [], []
    lit_forms = [forms(l["text"]) for l in literals]
    lit_numbered = [numbered_option(l["text"]) for l in literals]
    for name, data in blobs(path, limit, issues, notes):
        files += 1
        size += len(data)
        offsets = []                 # (offset, literal index): every occurrence, for placing prompts
        for i, fs in enumerate(lit_forms):
            for f in fs:
                found = list(hits(data, f, lit_numbered[i]))
                counts[i] += len(found)
                if want_offsets:
                    offsets.extend((at, i) for at in found)
        offsets.sort()
        keys = [o for o, _ in offsets]
        for start, end, raw in prompt_matches(data):
            cand = normalize(raw)
            if len(cand) < 12 and not ACTION_RE.fullmatch(cand):
                continue
            if joins is not None:
                parts = pool_parts(raw)
                if parts:
                    joins.setdefault(cand, parts)
            near = prompts.setdefault(cand, set())
            if want_offsets and keys:
                lo = bisect.bisect_left(keys, start - NEAR)
                hi = bisect.bisect_right(keys, end + NEAR)
                for _, i in offsets[lo:hi]:
                    near.add(i)
    return counts, prompts, files, size, issues, notes


def neighbour_candidates(cand, old_prompts):
    """(head, tail) splits of `cand` at a boundary where the head begins an old prompt-like string. A hint for the
    auditor that only a neighbouring string may have changed — never an exemption: a byte boundary between two native
    strings cannot be proven from the bytes."""
    out = []
    for i in boundaries(cand):
        head, tail = cand[:i], cand[i:].strip()
        if len(head) < 12 or len(tail) < 6:
            continue
        if any(o.startswith(head) for o in old_prompts):
            out.append((head, tail[:24].encode("utf-8")))
    return out


def split_parts(cand, gone):
    """(old string, the rest of it) when `cand` is the head or the tail of a prompt-like string the old release had and
    the new one does not, cut at a string boundary. A native binary's string pool holds strings with no separator, so
    two strings that sat side by side in the old release may have been read as one, and a new order then makes one of
    them look new (#1636: kiro-cli 2.29.1). A HINT for the auditor, never an exemption: a boundary is a heuristic, and
    the rest being somewhere in the new artifact does not show it is still shown with this string — the same bytes
    fit a prompt that lost its warning sentence."""
    out = []
    for o in gone:
        if len(o) <= len(cand):
            continue
        if o.startswith(cand) and len(cand) in boundaries(o):
            rest = o[len(cand):].strip()
        elif o.endswith(cand) and len(o) - len(cand) in boundaries(o):
            rest = o[:len(o) - len(cand)].strip()
        else:
            continue
        if len(rest) >= 6:
            out.append((o, rest))
    return out


ENCODINGS = ("utf-8", "utf-16-le")       # the two text forms prompt_matches reads (heads and neighbours are looked up in both)
IDENT_TEXT_RE = re.compile(r"[a-z][a-z0-9]*_[a-z0-9_]+")


def _ends_old_string(data, prefix, enc, at_least_one=64):
    """True when some occurrence of `prefix` (text) in `data`, in encoding `enc`, ends a string there: the character after
    it ends a string (a control character, quote or backslash, or the data ends), or the next string begins there with
    an upper-case letter right after sentence punctuation or a lower-case word (the pool joins `boundaries` reads), or a
    glued identifier begins there. A punctuation mark followed by a space is inside a string ("Do you want to proceed:
    keep …"), never its end. UTF-16LE is read in whole code units counted from the match itself: a UTF-16 run may start
    at an odd offset, as prompt_matches reads it."""
    pb = prefix.encode(enc)
    unit = 2 if enc == "utf-16-le" else 1
    punct = prefix[-1:] in (".", "?", "!", ":")
    word = prefix.rsplit(" ", 1)[-1]
    lower_join = len(prefix) >= 3 and prefix[-3:].isalpha() and prefix[-3:].islower() and not any(ch.isupper() for ch in word)
    at, seen = data.find(pb), 0
    while at >= 0 and seen < at_least_one:
        after = data[at + len(pb):at + len(pb) + 64 * unit]
        after = after[:len(after) - len(after) % unit].decode(enc, "replace")
        nxt = after[:1]
        if not nxt or ord(nxt) < 0x20 or nxt in "\"'`\\" or ((punct or lower_join) and "A" <= nxt <= "Z"):
            return True
        if IDENT_TEXT_RE.match(after):
            return True
        at, seen = data.find(pb, at + 1), seen + 1
    return False


def _find_text(data, text, enc):
    """Whether `text` occurs in `data` in encoding `enc`, at any offset (a UTF-16LE run may start at an odd one; the
    encoded text sets its own code-unit alignment)."""
    return data.find(text.encode(enc)) >= 0


def _first_string(text):
    """`text` up to the first pool join it shows itself (punctuation run into the next character, or a lower-case word into
    an upper-case letter): the neighbour after a join is one string, not everything glued after it."""
    m = re.search(r"[.?!)](?=[^\s.?!)])|[a-z](?=[A-Z])", text)
    return text[:m.end()] if m and len(text[:m.end()].encode("utf-8")) >= MIN_HEAD else text


def old_string_heads(path, cands, limit):
    """M-4652, set-based and position-free: for each fresh hit, the longest head of it (at least MIN_HEAD bytes in UTF-8)
    that the old release holds anywhere, in UTF-8 or in UTF-16LE, and whether the old release holds that head as a whole
    string (it ends a string there). An old string with only a new neighbour shows here as a complete head; a string new
    to the release has none. A hit the old release holds in full (only what followed it there differs) is complete as it
    is. So is a head that ends where the hit itself shows a pool join — sentence punctuation or a closing parenthesis run
    straight into the next character that is no space ("subdirs)admin", "back.Couldn", "finishes.(?i)"), or a lower-case
    word into an upper-case letter ("retryThis") — when the old release holds that head anywhere: the old string, with a
    new neighbour. The neighbour after such a join is judged on its own (`tails`): whether the old release holds it
    anywhere, in either form. All positions are in characters, so both forms are judged alike.
    Returns ({cand: (head or None, complete)}, {cand: (neighbour text, the old release holds it)})."""
    best = {c: (None, False) for c in cands}
    tails = {}
    min_chars = {}
    for c in cands:
        # The question mark and any immediate choices belong to the dialog, not a pool neighbour.
        if ACTION_RE.fullmatch(c):
            min_chars[c] = len(c)
            continue
        k = 0
        while k < len(c) and len(c[:k].encode("utf-8")) < MIN_HEAD:
            k += 1
        min_chars[c] = k
    cut_sets = {}
    for c in cands:
        cuts = set(boundaries(c)) | {m.start() for m in re.finditer(r"(?<=[a-z])(?=[a-z][a-z0-9]*_[a-z0-9_]+)", c)}
        joins = {k for k in cuts if 0 < k < len(c) and c[k - 1].islower() and c[k].isupper()}
        joins |= {m.end() for m in re.finditer(r"[.?!)](?=[^\s.?!)])", c)}
        cut_sets[c] = (cuts, joins)
    def note_tail(c, rest, held):
        prev = tails.get(c)
        if prev is None or prev[0] != rest:
            tails[c] = (rest, held)
        elif held and not prev[1]:
            tails[c] = (rest, True)
    for _, data in blobs(path, limit, [], []):
        for c, (t, held) in list(tails.items()):
            if not held and any(_find_text(data, t, e) for e in ENCODINGS):
                tails[c] = (t, True)
        for c in cands:
            mk = min_chars[c]
            if mk == 0 or len(c.encode("utf-8")) < MIN_HEAD:
                continue
            cuts, joins = cut_sets[c]
            for enc in ENCODINGS:
                if not _find_text(data, c[:mk], enc):
                    continue
                lo, hi = mk, len(c)
                while lo < hi:                           # the longest present head, in characters (prefix-closed)
                    mid = (lo + hi + 1) // 2
                    if _find_text(data, c[:mid], enc):
                        lo = mid
                    else:
                        hi = mid - 1
                if lo == len(c):
                    best[c] = (c, True)                  # all of it is in the old release
                    tails.pop(c, None)
                    break
                heads = sorted({lo} | {k for k in cuts | joins if mk <= k < lo}, reverse=True)
                for k in heads:                          # the longest head that ends an old string there
                    if (k in joins and k <= lo) or _ends_old_string(data, c[:k], enc):
                        head = c[:k]
                        if not best[c][1] or len(head) > len(best[c][0] or ""):
                            best[c] = (head, True)
                            rest = _first_string(c[k:]).strip()
                            if rest:
                                note_tail(c, rest, any(_find_text(data, rest, e) for e in ENCODINGS))
                            else:
                                tails.pop(c, None)
                        break
                else:
                    if not best[c][1] and len(c[:lo]) > len(best[c][0] or ""):
                        best[c] = (c[:lo], False)
    want = [c for c, (_, held) in tails.items() if not held]
    if want:                                             # a neighbour that sits in another file than its head: look again
        for _, data in blobs(path, limit, [], []):
            for c in want:
                t, held = tails[c]
                if not held and any(_find_text(data, t, e) for e in ENCODINGS):
                    tails[c] = (t, True)
    return best, tails


def variant_patterns(literals):
    """(literal index, words, compiled pattern) for every literal VARIANT_SURFACES follows: its words, lower-cased, in order,
    each a whole word, with up to VARIANT_GAP string characters between two of them (matched against lower-cased bytes)."""
    out = []
    gap = rb"[^\x00-\x1f\"'`\\]{1,%d}?" % VARIANT_GAP
    for i, l in enumerate(literals):
        if l.get("surface") not in VARIANT_SURFACES or l.get("retiredAfter"):
            continue
        words = WORD_RE.findall(l["text"].lower())
        if len(words) < VARIANT_MIN_WORDS or len(words) > 12:
            continue
        body = gap.join(re.escape(w.encode("ascii")) for w in words)
        body = body.replace(gap, rb"(?![a-z0-9])" + gap + rb"(?<![a-z0-9])")   # whole words inside (the ends: _word_edge)
        out.append((i, words, re.compile(body)))
    return out


def _word_edge(data, at):
    """True when the byte at `at`, beside a match, does not continue its word: no letter or digit there, or an upper-case
    letter — a native pool glues strings with no separator ("start URLFailed", "URLEnter Start")."""
    if at < 0 or at >= len(data):
        return True
    c = data[at:at + 1]
    return not c.isalnum() or c.isupper()


def literal_variants(new, old, literals, limit):
    """M-4652: {variant text: literal index} — strings of the new release that hold a followed literal's words in order but
    are not the literal (words added: a case change alone is skipped), and that the old release has nowhere, in any byte form. UTF-8
    text only (a second read of each release, only for the literals followed)."""
    pats = variant_patterns(literals)
    if not pats:
        return {}
    found = {}
    for _, data in blobs(new, limit, [], []):
        low = data.lower()
        for i, words, rx in pats:
            if low.find(max(words, key=len).encode("ascii")) < 0:
                continue
            for m in rx.finditer(low):
                raw = data[m.start():m.end()]
                if not (_word_edge(data, m.start() - 1) and _word_edge(data, m.end())):
                    continue
                if b"_" in raw or raw.count(b" ") < len(words) - 1:
                    continue                             # an identifier or a code, not text a person reads
                if len(WORD_RE.findall(raw.decode("utf-8", "replace"))) <= len(words):
                    continue                             # no word added: a case change only, which a case-blind regex reads too
                if re.search(rb"[.?!:;,] ", raw):
                    continue                             # across a sentence or clause end: the words of two
                if any(ch == 0x7f for ch in raw) or "\ufffd" in raw.decode("utf-8", "replace"):
                    continue                             # binary bytes between the words: no text
                text = raw.decode("utf-8", "replace")
                if text == literals[i]["text"] or literals[i]["text"] in text:
                    continue
                found.setdefault(text, i)
    if not found:
        return {}
    want = {t: forms(t) for t in found}
    seen = set()
    for _, data in blobs(old, limit, [], []):
        for t, fs in want.items():
            if t not in seen and present(data, fs, numbered_option(t)):
                seen.add(t)
    return {t: i for t, i in sorted(found.items()) if t not in seen}


def rests_present(path, rests, limit):
    """Which of `rests` occur in the artifact, in any of a literal's byte forms (a second read, only when needed)."""
    want = {r: forms(r) for r in rests}
    found = set()
    for _, data in blobs(path, limit, [], []):
        for r, fs in want.items():
            if r not in found and present(data, fs, numbered_option(r)):
                found.add(r)
        if len(found) == len(want):
            break
    return found


def load_manifest(path, backend):
    try:
        with open(path, encoding="utf-8") as fh:
            manifest = json.load(fh)
    except (OSError, ValueError) as e:
        fail("cannot read the manifest %s (%s)" % (path, e))
    backends = manifest.get("backends") if isinstance(manifest, dict) else None
    if not isinstance(backends, dict) or not backends:
        fail("the manifest has no backends")
    # Separate watch ledgers can exercise the same AgEnD backend (OpenCode 1 and 2).
    channels = manifest.get("channels", {})
    if not isinstance(channels, dict):
        fail("malformed watch channels")
    if backend in channels:
        spec = channels[backend]
        if not isinstance(spec, dict) or not isinstance(spec.get("backend"), str) or spec["backend"] not in backends:
            fail("invalid detector mapping for %s" % backend)
        backend = spec["backend"]
    if backend not in backends:
        fail("unknown backend %r (one of: %s)" % (backend, ", ".join(sorted(set(backends) | set(channels)))))
    literals = backends[backend].get("literals") if isinstance(backends[backend], dict) else None
    if not isinstance(literals, list) or not literals:
        fail("the manifest has no literals for %s" % backend)
    for l in literals:
        if not isinstance(l, dict) or not isinstance(l.get("text"), str) or not l["text"] or not isinstance(l.get("surface"), str):
            fail("the manifest's %s literals are malformed" % backend)
        for k in ("file", "symbol"):
            l.setdefault(k, "?")
        l.setdefault("line", 0)
    return manifest, literals


def main(argv):
    if len(argv) > 1 and argv[1] in ("-h", "--help"):
        print(__doc__.strip())
        return 0
    args = list(argv[1:])
    manifest_path = os.path.join(HERE, "manifest.json")
    limit = MAX_MEMBER
    if "--manifest" in args:
        i = args.index("--manifest")
        if i + 1 >= len(args):
            fail("--manifest needs a path", 2)
        manifest_path = args[i + 1]
        del args[i:i + 2]
    if "--max-member" in args:          # tests only: a small bound, to show that it holds
        i = args.index("--max-member")
        try:
            limit = int(args[i + 1])
        except (IndexError, ValueError):
            fail("--max-member needs a byte count", 2)
        del args[i:i + 2]
    if len(args) != 3:
        fail("usage: precheck.py <backend> <old> <new> [--manifest PATH]", 2)
    backend, old, new = args
    manifest, literals = load_manifest(manifest_path, backend)

    c_old, p_old, f_old, s_old, i_old, n_old = scan(old, literals, False, limit)
    joins = {}
    c_new, p_new, f_new, s_new, i_new, n_new = scan(new, literals, True, limit, joins)

    def where(l):
        return "%s:%s %s" % (l["file"], l["line"], l["symbol"])

    print("precheck %s (manifest %s, %d literals)" % (backend, manifest.get("source", "?"), len(literals)))
    print("  old: %s — %d file(s), %.1f MB" % (old, f_old, s_old / 1e6))
    print("  new: %s — %d file(s), %.1f MB" % (new, f_new, s_new / 1e6))
    for side, issues, notes in (("old", i_old, n_old), ("new", i_new, n_new)):
        for x in issues:
            print("  INCOMPLETE (%s): %s" % (side, x))
        for x in notes[:10]:
            print("  note (%s): %s" % (side, x))

    if backend == "kiro-cli":
        marked = sum(1 for l in literals if l.get("embeddedIn"))
        print("  note: kiro-cli keeps its TUI (tui.js) and engine in zstd frames inside the binary; this stdlib-only precheck does not read them, so text only there is invisible here (%d literal(s) marked embedded-only)" % marked)

    present = [i for i, n in enumerate(c_old) if n]
    # A literal sources.json marks retired upstream (kept by AgEnD for hosts on older releases) is expected to go.
    gone = [i for i in present if not c_new[i]]
    retired = [i for i in gone if literals[i].get("retiredAfter")]
    # M-3752 (leader D2): text sources.json marks embedded-only lives where this stdlib-only reader cannot look (kiro's
    # zstd-framed tui.js and engine); its copy in the plain artifact going is listed, not judged.
    embedded = [i for i in gone if not literals[i].get("retiredAfter") and literals[i].get("embeddedIn")]
    missing = [i for i in gone if not literals[i].get("retiredAfter") and not literals[i].get("embeddedIn")]
    changed = [i for i in present if c_new[i] and c_new[i] != c_old[i]]
    appeared = [i for i, n in enumerate(c_old) if not n and c_new[i]]
    print("\nliterals in the old artifact: %d of %d (the rest are AgEnD's own text, or this CLI never had them)" % (len(present), len(literals)))

    def show(title, idx):
        print("\n%s: %d" % (title, len(idx)))
        for i in idx:
            l = literals[i]
            print("  [%s] %d -> %d  %s   (%s)" % (l["surface"], c_old[i], c_new[i], json.dumps(l["text"][:100], ensure_ascii=False), where(l)))

    show("MISSING (in old, not in new)", missing)
    if retired:
        print("\nRETIRED UPSTREAM (expected: kept for releases up to the version named, not a finding): %d" % len(retired))
        for i in retired:
            l = literals[i]
            print("  [%s] %d -> 0  %s   (%s; last in %s)" % (l["surface"], c_old[i], json.dumps(l["text"][:100], ensure_ascii=False), where(l), l["retiredAfter"]))
    if embedded:
        print("\nEMBEDDED ONLY (lives in a compressed part this precheck cannot read; not a finding): %d" % len(embedded))
        for i in embedded:
            l = literals[i]
            print("  [%s] %d -> 0  %s   (%s; in %s)" % (l["surface"], c_old[i], json.dumps(l["text"][:100], ensure_ascii=False), where(l), l["embeddedIn"]))
    show("COUNT CHANGED", changed)
    show("APPEARED (not in old, in new)", appeared)

    # Every prompt-like string the old release does not have is fresh. M-4652: it is MAJOR only when it is dialog-shaped and
    # the old release holds it nowhere as a whole string (below); the rest is LOOK. Hints are for the auditor.
    fresh = sorted(c for c in p_new if c not in p_old)
    # #2883 (leader: conservative): a fresh hit with a run of spaces inside may be two pooled strings read as one. It
    # stays fresh — the verdict and BASIS are untouched — and its parts' counts alone, in both releases, are listed.
    joined = {c: joins[c] for c in fresh if c in joins}
    texts = sorted({t for parts in joined.values() for t in parts})
    in_old = fragment_counts(old, texts, limit) if texts else {}
    in_new = fragment_counts(new, texts, limit) if texts else {}
    gone_prompts = sorted(c for c in p_old if c not in p_new)
    # #1636: a string that was one half of an old glued pair, whose other half is still somewhere in the new artifact,
    # may be the old text in a new string order — said as a hint for the auditor; it stays a new prompt.
    splits = {c: split_parts(c, gone_prompts) for c in fresh}
    wanted = sorted({rest for parts in splits.values() for _, rest in parts})
    have = rests_present(new, wanted, limit) if wanted else set()
    # M-4652: set-based — does the old release hold a fresh hit's own string anywhere (as a whole string)? A dialog- or
    # option-set-shaped string it holds nowhere is new to the release: MAJOR. Everything else is LOOK, with its bytes.
    heads, tails = old_string_heads(old, fresh, limit) if fresh else ({}, {})
    lit_texts = {l["text"] for l in literals if len(l["text"]) >= MIN_HEAD}

    def matched_cut(c):
        """(the detector literal this hit is, whole or as its head before a pool join, and where it ends) — AgEnD already
        reads that text — or (None, None). A regex's text run may lack a leading character class ("[Ee]nter to confirm" →
        "nter to confirm")."""
        for k in [len(c)] + sorted(boundaries(c), reverse=True):
            h = c[:k].strip()
            for t in (h, h[1:]):
                if t in lit_texts:
                    return t, k
        return None, None

    def matched_literal(c):
        return matched_cut(c)[0]

    # The neighbour after a matched literal's head is judged on its own too, whether or not the old release has the
    # literal: "Enter to confirm" + a new "Allow remote files?" is a new dialog (Prism, #5394 R2).
    lit_neighbours = {}
    for c in fresh:
        t, k = matched_cut(c) if DIALOG_RE.search(c) else (None, None)
        if t and k < len(c):
            rest = _first_string(c[k:]).strip()
            if rest and DIALOG_RE.search(rest) and not matched_literal(rest):
                lit_neighbours[c] = rest
    held_neighbours = rests_present(old, sorted(set(lit_neighbours.values())), limit) if lit_neighbours else set()
    new_dialogs, look = [], []
    for c in fresh:
        hints = []
        head, whole = heads.get(c, (None, False))
        glued = [(o, rest) for o, rest in splits[c] if rest in have]
        if glued:
            hints.append("the old release had it glued to %s, which the new one still has elsewhere (only the string order changed?)" % json.dumps(glued[0][1][:40], ensure_ascii=False))
        if whole:
            hints.append("the old release has %s as a whole string: only its neighbour is new" % json.dumps(head[:60], ensure_ascii=False))
        if MARKDOWN_RE.search(c):
            hints.append("has markdown ** (embedded docs?)")
        surfaces = sorted({literals[i]["surface"] for i in p_new[c]})
        loud = [s_ for s_ in surfaces if s_ not in QUIET_SURFACES]
        entry = (c, loud or surfaces, sorted(p_new[c])[:3], hints)
        split = neighbour_candidates(c, p_old)
        if split and not whole:
            hints.append("the old release has %s… (only a neighbouring string changed?)" % json.dumps(split[0][0][:40], ensure_ascii=False))
        tail, tail_held = tails.get(c, ("", True))
        # A new dialog-shaped neighbour after a join is a new dialog, whatever the head is (an old string or a literal).
        new_neighbour = bool(tail) and not tail_held and bool(DIALOG_RE.search(tail)) and not matched_literal(tail)
        if not new_neighbour and c in lit_neighbours and lit_neighbours[c] not in held_neighbours:
            new_neighbour, tail = True, lit_neighbours[c]
        if new_neighbour:
            whole = False
            hints.append("its neighbour %s is new and dialog-shaped" % json.dumps(tail[:60], ensure_ascii=False))
        known = matched_literal(c) if DIALOG_RE.search(c) and not whole and not new_neighbour else None
        if known:
            hints.append("AgEnD already matches %s" % json.dumps(known[:60], ensure_ascii=False))
        if DIALOG_RE.search(c) and not whole and not known:
            if head and not new_neighbour:
                hints.append("the old release has only its head %s, never as a whole string" % json.dumps(head[:60], ensure_ascii=False))
            new_dialogs.append(entry)
        else:
            look.append(entry)

    variants = literal_variants(new, old, literals, limit)

    def show_hits(title, hits, limit_n):
        print("\n%s: %d" % (title, len(hits)))
        for c, surfaces, near, hints in hits[:limit_n]:
            tag = ("[%s] " % ",".join(surfaces)) if near else ""
            where_ = ("   near %s" % "; ".join(json.dumps(literals[i]["text"][:40], ensure_ascii=False) for i in near)) if near else ""
            print("  %s%s%s%s" % (tag, json.dumps(c[:140], ensure_ascii=False), where_, ("   hint: " + "; ".join(hints)) if hints else ""))
        if len(hits) > limit_n:
            print("  … %d more" % (len(hits) - limit_n))
    show_hits("NEW DIALOG-SHAPED STRINGS (the old release has none of them anywhere)", new_dialogs, 40)
    print("\nVARIANTS OF A DETECTOR LITERAL (its words in order, with words added; the old release has none of them): %d" % len(variants))
    for t, i in list(variants.items())[:40]:
        print("  [%s] %s   variant of %s   (%s)" % (literals[i]["surface"], json.dumps(t[:140], ensure_ascii=False), json.dumps(literals[i]["text"][:60], ensure_ascii=False), where(literals[i])))
    show_hits("NEW PROMPT-LIKE STRINGS to look at (an old string beside a new neighbour, or not dialog-shaped)", look, 40)
    print("\nPOSSIBLE NEIGHBOUR REORDERS (a run of spaces inside a new hit; evidence only, the verdict is unchanged): %d" % len(joined))
    for c in sorted(joined)[:20]:
        frags = " | ".join("%s (old %d, new %d)" % (json.dumps(t[:60], ensure_ascii=False), in_old[t], in_new[t]) for t in joined[c])
        alone = all(in_old[t] and in_new[t] for t in joined[c])
        print("  " + json.dumps(c[:140], ensure_ascii=False) + "   = " + frags + ("   — each part exists alone in both versions" if alone else ""))
    print("\nPROMPT-LIKE STRINGS gone in the new artifact: %d" % len(gone_prompts))
    for c in gone_prompts[:20]:
        print("  " + json.dumps(c[:140], ensure_ascii=False))

    reasons_major, reasons_minor = [], []
    incomplete = ["old: " + x for x in i_old] + ["new: " + x for x in i_new]
    if incomplete:
        reasons_major.append("the scan was incomplete, so it cannot vouch for this release — %s" % "; ".join(incomplete[:4]))
    if len(present) < MIN_COVERAGE:
        reasons_major.append("only %d of the backend's literals were found in the old artifact: this check cannot see the CLI's text (compressed or encoded?) — audit by hand" % len(present))
    if missing:
        reasons_major.append("%d detector literal(s) missing: %s" % (len(missing), "; ".join("[%s] %s" % (literals[i]["surface"], json.dumps(literals[i]["text"][:60], ensure_ascii=False)) for i in missing[:5])))
    if new_dialogs:
        reasons_major.append("%d dialog-shaped string(s) new to the release: %s" % (len(new_dialogs), "; ".join(json.dumps(c[:60], ensure_ascii=False) for c, _, _, _ in new_dialogs[:5])))
    if variants:
        reasons_major.append("%d reworded variant(s) of a detector literal: %s" % (len(variants), "; ".join("%s (of %s)" % (json.dumps(t[:60], ensure_ascii=False), json.dumps(literals[i]["text"][:40], ensure_ascii=False)) for t, i in list(variants.items())[:5])))
    if changed:
        reasons_minor.append("%d literal count(s) changed" % len(changed))
    if appeared:
        reasons_minor.append("%d literal(s) appeared" % len(appeared))
    if look:
        reasons_minor.append("%d new prompt-like string(s) to look at (old strings with new neighbours, or not dialog-shaped)" % len(look))
    verdict = "MAJOR" if reasons_major else "LOOK" if reasons_minor else "NONE"
    print("")
    for r in reasons_major + reasons_minor:
        print("REASON: " + r)
    # For triage only — the verdict is the next line. "hard": what makes it MAJOR; "hinted": LOOK hits beside a known
    # detector literal (the ones an auditor's quick look starts with).
    # The BASIS line's format is fixed (the daily schedule parses it): "BASIS: hard=<int>; hinted=<int>".
    hinted = sum(1 for _, sf, near, _ in look if near and any(x not in QUIET_SURFACES for x in sf))
    coverage = 1 if len(present) < MIN_COVERAGE else 0
    hard = len(missing) + len(incomplete) + coverage + len(new_dialogs) + len(variants)
    print("BASIS-DETAIL: missing %d, incomplete %d, coverage %d, new dialog-shaped strings %d, literal variants %d, look hits near a literal %d" % (
        len(missing), len(incomplete), coverage, len(new_dialogs), len(variants), hinted))
    print("BASIS: hard=%d; hinted=%d" % (hard, hinted))
    print("PRECHECK: " + verdict)
    return 4 if verdict == "MAJOR" and incomplete else 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except SystemExit:
        raise
    except BaseException as e:            # any failure ends with a verdict line, never a bare traceback
        fail("%s: %s" % (type(e).__name__, e))

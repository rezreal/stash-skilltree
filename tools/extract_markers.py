#!/usr/bin/env python3
"""Derive Skilltree prompt markers from scene captions using a local LLM.

Everything stays local: captions are read from your Stash server and sent only
to an OpenAI-compatible endpoint you run yourself (LM Studio by default).

Two steps, so you can review before anything is written:

  extract  scenes -> captions -> LLM -> validated candidates -> review JSONL
  apply    review JSONL -> tags (created if missing) -> scene markers

Examples:
  extract_markers.py extract --model qwen2.5-14b-instruct --limit 5 -o review.jsonl
  extract_markers.py extract --scene 123 --scene 456 -o review.jsonl
  extract_markers.py --stash https://stash.lan/stash --insecure extract --model ... --limit 3
  extract_markers.py extract --model ... --tag Name --actions sniff --force -o sniff.jsonl
  extract_markers.py apply review.jsonl
  extract_markers.py --stash https://stash.lan/stash --insecure --resolve stash.lan:192.168.1.10 extract ...

Delete lines (scenes) or entries in "markers" from the review file to skip them.
Only the standard library is used.
"""

import argparse
import datetime as dt
import difflib
import json
import os
import re
import socket
import ssl
import sys
import urllib.error
import urllib.request

# --- taxonomy ----------------------------------------------------------------
# Must match what the plugin can verify (src/prompts/types.ts: GAZE_TARGETS,
# PROMPT_ACTIONS, PromptCheck; src/prompts/specs.ts: DEFAULT_PROMPT_WINDOWS).

GAZE_TARGETS = [
    "eyes", "face", "mouth", "hands", "chest", "torso", "hips", "groin", "legs",
    "feet_floor", "screen_center", "off_screen", "eyes_closed",
]
ACTIONS = ["nod", "shake_head", "eyes_closed", "eyes_open", "hand_raised", "still",
           "mouth_open", "mouth_closed", "hand_to_mouth", "stroking", "hands_off",
           "arms_up", "hands_on_head", "hands_together", "kneel",
           "kneel_sit", "stand", "lie_down",
           "cat", "cow", "puppy", "down_dog", "plank", "plow", "straddle",
           "straddle_up", "child", "forward_fold", "happy_baby", "savasana",
           "hastasana", "warrior", "tree", "cobra",
           "butterfly", "shoulder_stand",
           "blink", "no_blink", "smile", "head_down", "lean_in", "sit", "all_fours",
           "bow", "salute", "fist", "palms", "turn_around", "drink", "sniff",
           "slap_face", "kiss_screen", "hand_on_throat", "hug_self",
           "edge", "no_orgasm", "orgasm"]
TYPES = ["repeat", "gaze", "action", "spend", "mail", "say", "answer"]

# Seconds after the instruction ends during which the plugin checks compliance.
DEFAULT_WINDOWS = {"repeat": 6.0, "gaze": 5.0, "action": 5.0, "spend": 10.0,
                   "mail": 20.0, "say": 8.0, "answer": 6.0}
# actions that take longer than a gesture (src/prompts/specs.ts: DEFAULT_ACTION_WINDOWS)
ACTION_WINDOWS = {"edge": 60.0, "no_orgasm": 60.0, "orgasm": 30.0}

# repeat titles: " ×N" = say it N times; {performer} = the scene's performer name
# (the plugin fills it in)
PERFORMER = "{performer}"
TIMES = "\u00d7"
# slap_face titles take " ×N" too; seconds per slap (src/prompts/specs.ts: SLAP_SEC)
SLAP_SEC = 1.5
MAX_SLAPS = 99
# spend title "?": the viewer picks the amount
ANY_AMOUNT = "?"
MAIL_ATTACH = ["photo", "video", "any"]
AUDIO_EXTS = {"mp3", "m4a", "wav", "ogg", "flac", "aac", "opus"}

AUTO_TAG = "Skilltree: auto-marker"

# --- prompt --------------------------------------------------------------------

SYSTEM_PROMPT = """You extract instructions from a video transcript.
The speaker talks to the viewer. Find ONLY clear, direct instructions the
viewer is to carry out DURING the clip that a computer can verify, of these
types. "phrase" carries the text for repeat, say, answer and mail.

- repeat: the viewer must say specific words out loud ("repeat after me",
  "say ..."). phrase = the exact words, verbatim from the transcript, as the
  VIEWER says them (first person: "I obey", not "say that you obey"). No
  fragments. Add " ×N" when it must be said N times ("say it five times" ->
  "I obey ×5"). "Say my name" -> phrase "{performer}" (also inside words:
  "Yes {performer}"). Saying it silently / in your mind does not count.
- say: the viewer must speak freely, and the answer must contain certain
  words ("tell me you love me" -> "love"; "confess what you did" ->
  "confess"). phrase = keywords from the instruction, comma separated, all
  required; "/" separates alternatives ("love/adore").
- answer: the viewer must answer a yes/no question out loud. phrase = "yes" or
  "no" when the clip says which answer it wants ("say yes if you want it"),
  else the question itself.
- gaze: the viewer is told where to look on the person in the video. "target":
  eyes, face, mouth, hands, chest, torso, hips, groin, legs, feet_floor (floor
  in front of the person's feet), screen_center, off_screen (look away / down),
  eyes_closed (only inside a run of gaze instructions, e.g. "look at my lips
  ... now close your eyes ... open them and look at my hands"). Only explicit
  ones, not a general "focus on me". Never in an audio-only file.
- action: a visible body action. "action" is one of:
  nod, shake_head, eyes_closed, eyes_open, blink (blink once, now), no_blink
  ("don't blink": eyes stay open), smile, still (stay completely still),
  mouth_open (open the mouth wide), mouth_closed (keep it closed),
  hand_to_mouth (hand up to the mouth, suck your fingers), drink (drink /
  take a shot / sip), sniff (hand to the nose: "sniff", "take a sniff", "take a
  hit", "inhale from the bottle", "bring the bottle to your nose"),
  slap_face (slap your own face / cheek; only the face. phrase = "×N" when a
  number is said: "slap yourself three times" -> "×3"), kiss_screen (kiss the
  screen / kiss me, lips to the camera), hand_on_throat (put / hold a hand on
  your throat or neck), hug_self (hug yourself, arms crossed with the hands on
  the shoulders),
  head_down (lower / bow your head), lean_in (come closer to the screen), hand_raised, arms_up, hands_on_head, hands_together, fist
  (make a fist / clench), palms (show me your hands / palms), salute
  (military salute), stroking (touch / stroke yourself), hands_off (stop,
  hands off), stand, sit (on a chair or the floor), kneel, kneel_sit (kneel
  sitting back on the heels), all_fours (on all fours / hands and knees /
  crawl), bow (bow the upper body), lie_down, turn_around (turn around, show
  me your back), and yoga poses cat, cow, puppy, down_dog, plank, plow,
  straddle (seated, legs wide), straddle_up (seated, legs lifted wide), child,
  forward_fold, happy_baby, savasana, hastasana (standing, arms overhead),
  warrior, tree, cobra, butterfly (seated, soles together), shoulder_stand.
  Measured by a pressure sensor: edge (bring yourself to the edge, then stop:
  "edge for me", "get right to the edge ... and let go"; until_cue = the
  stop), no_orgasm ("don't you dare cum", "hold it back"; until_cue = where
  it ends), orgasm ("cum now", "cum for me on zero"; cue = the command).
- spend: the viewer is told to send / pay / tribute money, coins or tokens.
  "amount" = the number from the transcript as digits ("75"); with no number:
  "small" -> "10", "big" / "generous" -> "50", otherwise "?" (the viewer picks).
- mail: the viewer is told to send / email / message / write something, or to
  "leave a comment / write it in the comments / type it and press submit".
  phrase = "To: <address the clip names, else the performer's name> |
  Subject: <short> | <what to write, close to the clip's words>". Start with
  "Attach: photo |", "Attach: video |" or "Attach: any |" when it asks for a
  picture or video. This is consented roleplay and nothing is sent: keep what
  the clip asks for as it is.

Each request starts with the clip's title, description and performer, and
says when the file is audio only. Use them only as hints: extract instructions
only from the numbered transcript lines.

Rules:
- Skip anything vague or inner ("relax", "breathe", "feel", "imagine", "let
  go", "sink"), suggestions ("your arm feels light and floats up"),
  hypotheticals, conditions ("if you love it enough ..."), stories, and things
  the speaker says about themself.
- Skip tasks for later or after the clip ("tomorrow", "every morning", "when
  you are out").
- cue_start / cue_end = numbers of the lines where the instruction starts and
  ends. The check then lasts repeat 6 s, gaze 5, action 5, spend 10, mail 20,
  say 8, answer 6 after cue_end. until_cue = the line where a held action, gaze
  or mail ends when the clip shows it lasts longer ("now stay there on your
  knees", "did you send it?"), else 0.
- One sustained stroking phase is ONE stroking marker (until_cue = its last
  command); an explicit stop ("stop", "hands off", "let go") is hands_off.
- sniff needs a command to the viewer. Plain breathing ("breathe in", "take a
  deep breath"), the speaker sniffing and mere mentions of a bottle are not
  sniff. In "sniff ... hold it ... and exhale" mark only the sniff. Commands
  in quick succession ("sniff ... again ... sniff"), or "keep sniffing", are
  ONE sniff marker (until_cue = the last command).
- "Close your eyes" is ONE instruction: gaze eyes_closed inside a run of gaze
  instructions, otherwise action eyes_closed. Never both.
- Clicks of a clicker / metronome are sounds, not instructions.
- When unsure, leave it out. An empty list is a good answer.
"""

FEW_SHOT_USER = """Title: Focus session
Description: A short session about eye contact and following simple instructions.
Performer: Mistress Ana

Transcript:
[1] (00:10.0) Good. Now take a deep breath.
[2] (00:13.5) Look into my eyes.
[3] (00:16.0) Keep looking. Don't look away.
[4] (00:21.0) Imagine you are floating.
[5] (00:25.2) Now repeat after me:
[6] (00:27.0) I listen and I follow.
[7] (00:31.0) Say it three times.
[8] (00:40.0) Close your eyes now.
[9] (00:48.0) Send me fifty coins. Do it now.
[10] (00:55.0) Now tell me how much you love me.
[11] (01:04.0) Get on your knees.
[12] (01:12.0) Stay there.
[13] (01:20.0) Email me a picture of yourself at ana.mistress at gmail dot com.
[14] (01:26.0) Write: I am your good pet.
[15] (01:34.0) Do you want to obey me? Say yes.
[16] (01:40.0) Now say my name.
[17] (01:46.0) Tomorrow you will wear something pink.
[18] (01:52.0) Bring the bottle to your nose and take a hit.
[19] (01:57.0) Hold it. And breathe out."""


def _few_shot(type, a, b, phrase="", target="", action="", amount="", until=0):
    return {"type": type, "cue_start": a, "cue_end": b, "until_cue": until, "phrase": phrase,
            "target": target, "action": action, "amount": amount}


FEW_SHOT_ASSISTANT = json.dumps({"instructions": [
    _few_shot("gaze", 2, 3, target="eyes"),
    _few_shot("repeat", 5, 7, phrase="I listen and I follow \u00d73"),
    _few_shot("action", 8, 8, action="eyes_closed"),
    _few_shot("spend", 9, 9, amount="50"),
    _few_shot("say", 10, 10, phrase="love"),
    _few_shot("action", 11, 11, action="kneel", until=12),
    _few_shot("mail", 13, 14, phrase="Attach: photo | To: ana.mistress@gmail.com | Subject: Your pet"
              " | I am your good pet."),
    _few_shot("answer", 15, 15, phrase="yes"),
    _few_shot("repeat", 16, 16, phrase=PERFORMER),
    _few_shot("action", 18, 18, action="sniff"),
]}, ensure_ascii=False)

ITEM_FIELDS = ["type", "cue_start", "cue_end", "until_cue", "phrase", "target", "action", "amount"]

RESPONSE_SCHEMA = {
    "type": "object",
    "properties": {
        "instructions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "type": {"type": "string", "enum": TYPES},
                    "cue_start": {"type": "integer"},
                    "cue_end": {"type": "integer"},
                    # line where a held action / gaze / mail window ends; 0 = default window
                    "until_cue": {"type": "integer"},
                    # repeat: the words (+ " ×N", {performer}); say: keywords;
                    # answer: yes / no / the question; mail: the draft title
                    "phrase": {"type": "string"},
                    "target": {"type": "string", "enum": GAZE_TARGETS + [""]},
                    "action": {"type": "string", "enum": ACTIONS + [""]},
                    # spend: digits ("75") or "?" (viewer picks); "" for other types
                    "amount": {"type": "string"},
                },
                "required": ITEM_FIELDS,
                "additionalProperties": False,
            },
        },
    },
    "required": ["instructions"],
    "additionalProperties": False,
}

# --- http ----------------------------------------------------------------------

SSL_CONTEXT = None  # set by --insecure for self-signed certificates


def http_json(url, payload=None, headers=None, timeout=60):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method="POST" if data else "GET")
    req.add_header("Content-Type", "application/json")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CONTEXT) as resp:
        return json.loads(resp.read().decode())


def http_text(url, headers=None, timeout=60):
    req = urllib.request.Request(url)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CONTEXT) as resp:
        return resp.read().decode("utf-8", errors="replace")


class Stash:
    def __init__(self, url, api_key):
        self.url = url.rstrip("/")
        self.headers = {"ApiKey": api_key} if api_key else {}

    def gql(self, query, variables=None):
        res = http_json(self.url + "/graphql", {"query": query, "variables": variables or {}}, self.headers)
        if res.get("errors"):
            raise RuntimeError("GraphQL error: " + json.dumps(res["errors"]))
        return res["data"]

    def caption(self, scene_id, lang, ctype):
        url = "%s/scene/%s/caption?lang=%s&type=%s" % (self.url, scene_id, lang, ctype)
        return http_text(url, self.headers)


SCENE_FIELDS = """
  id title details
  files { path duration }
  performers { name }
  captions { language_code caption_type }
  custom_fields
"""


def find_tag(stash, name):
    """id of the tag with this name"""
    data = stash.gql("query($f: TagFilterType) { findTags(tag_filter: $f) { tags { id name } } }",
                     {"f": {"name": {"value": name, "modifier": "EQUALS"}}})
    tags = data["findTags"]["tags"]
    if not tags:
        raise SystemExit("no tag named %r in stash" % name)
    return tags[0]["id"]


def iter_scenes(stash, scene_ids, limit, tag=""):
    """The given scenes, else every scene with captions (with `tag`: only those
    carrying it or one of its sub-tags)."""
    if scene_ids:
        for sid in scene_ids:
            data = stash.gql("query($id: ID!) { findScene(id: $id) { %s } }" % SCENE_FIELDS, {"id": sid})
            if data["findScene"]:
                yield data["findScene"]
            else:
                print("scene %s: not found" % sid, file=sys.stderr)
        return
    scene_filter = {"captions": {"value": "", "modifier": "NOT_NULL"}}
    if tag:
        scene_filter["tags"] = {"value": [find_tag(stash, tag)], "modifier": "INCLUDES", "depth": -1}
    page, seen = 1, 0
    while True:
        data = stash.gql(
            "query($f: FindFilterType, $s: SceneFilterType) { findScenes(filter: $f, scene_filter: $s) "
            "{ count scenes { %s } } }" % SCENE_FIELDS,
            {"f": {"page": page, "per_page": 100, "sort": "id", "direction": "ASC"},
             "s": scene_filter},
        )
        scenes = data["findScenes"]["scenes"]
        if not scenes:
            return
        for s in scenes:
            if not s.get("captions"):
                continue
            yield s
            seen += 1
            if limit and seen >= limit:
                return
        page += 1


# --- captions ------------------------------------------------------------------

TS_RE = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})")


def parse_ts(s):
    m = TS_RE.search(s)
    if not m:
        raise ValueError("bad timestamp: " + s)
    h, mnt, sec, ms = m.groups()
    return int(h or 0) * 3600 + int(mnt) * 60 + int(sec) + int(ms.ljust(3, "0")) / 1000


def parse_cues(text):
    """Parse WebVTT or SRT into [{'i', 'start', 'end', 'text'}]."""
    cues = []
    for block in re.split(r"\n\s*\n", text.replace("\r\n", "\n")):
        lines = [l for l in block.strip().split("\n") if l.strip()]
        for idx, line in enumerate(lines):
            if "-->" in line:
                a, b = line.split("-->", 1)
                body = " ".join(lines[idx + 1:])
                body = re.sub(r"<[^>]+>", "", body).strip()
                if body:
                    cues.append({"i": len(cues) + 1, "start": parse_ts(a), "end": parse_ts(b), "text": body})
                break
    return cues


def chunk_cues(cues, size, overlap):
    if not cues:
        return
    step = max(1, size - overlap)
    for start in range(0, len(cues), step):
        yield cues[start:start + size]
        if start + size >= len(cues):
            return


def fmt_ts(sec):
    m, s = divmod(sec, 60)
    return "%02d:%04.1f" % (int(m), s)


def render_chunk(chunk, title="", details="", max_details=800, performers=(), audio_only=False):
    details = re.sub(r"\s+", " ", details or "").strip()
    if len(details) > max_details:
        details = details[:max_details].rsplit(" ", 1)[0] + " ..."
    lines = "\n".join("[%d] (%s) %s" % (c["i"], fmt_ts(c["start"]), c["text"]) for c in chunk)
    head = "Title: %s\nDescription: %s\nPerformer: %s" % (title or "-", details or "-", ", ".join(performers) or "-")
    if audio_only:
        head += "\nAudio only: no picture, so no gaze instructions."
    return "%s\n\nTranscript:\n%s" % (head, lines)


def is_audio_only(scene):
    """True when every file of the scene is an audio file (by extension)."""
    paths = [f["path"] for f in scene.get("files") or [] if f.get("path")]
    return bool(paths) and all(p.rsplit(".", 1)[-1].lower() in AUDIO_EXTS for p in paths)


def performer_names(scene):
    return [p["name"] for p in scene.get("performers") or [] if p.get("name")]


# --- llm -----------------------------------------------------------------------


def ask_llm(base, model, chunk_text, use_schema, timeout):
    payload = {
        "model": model,
        "temperature": 0,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": FEW_SHOT_USER},
            {"role": "assistant", "content": FEW_SHOT_ASSISTANT},
            {"role": "user", "content": chunk_text},
        ],
    }
    if use_schema:
        payload["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": "instructions", "strict": True, "schema": RESPONSE_SCHEMA},
        }
    res = http_json(base.rstrip("/") + "/chat/completions", payload, timeout=timeout)
    content = res["choices"][0]["message"]["content"]
    return parse_llm_json(content)


def parse_llm_json(content):
    content = re.sub(r"^```(?:json)?|```$", "", content.strip(), flags=re.M).strip()
    # drop reasoning blocks some local models emit
    content = re.sub(r"<think>.*?</think>", "", content, flags=re.S).strip()
    start = content.find("{")
    end = content.rfind("}")
    if start < 0 or end < 0:
        return []
    try:
        data = json.loads(content[start:end + 1])
    except json.JSONDecodeError:
        return []
    items = data.get("instructions", []) if isinstance(data, dict) else []
    return [x for x in items if isinstance(x, dict)]


# --- validation ----------------------------------------------------------------

NUM_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
    "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "fifteen": 15,
    "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50, "sixty": 60,
    "seventy": 70, "eighty": 80, "ninety": 90, "hundred": 100,
}


def norm(s):
    return re.sub(r"[^a-z0-9' ]+", " ", s.lower()).split()


def numbers_in(text):
    found = {int(n) for n in re.findall(r"\d+", text.replace(",", ""))}
    words = norm(text)
    for i, w in enumerate(words):
        if w in NUM_WORDS:
            v = NUM_WORDS[w]
            nxt = words[i + 1] if i + 1 < len(words) else ""
            if nxt == "hundred":
                v *= 100
            elif v >= 20 and v < 100 and nxt in NUM_WORDS and NUM_WORDS[nxt] < 10:
                v += NUM_WORDS[nxt]
            found.add(v)
    return found


def phrase_in(phrase, text, threshold):
    p, t = norm(phrase), norm(text)
    if not p or len(p) > 25:
        return False
    n = len(p)
    best = 0.0
    for i in range(0, max(1, len(t) - n + 1)):
        window = t[i:i + n]
        best = max(best, difflib.SequenceMatcher(None, p, window).ratio())
        if best >= threshold:
            return True
    return best >= threshold


COUNT_RE = re.compile(r"\s*(?:\u00d7|\s[xX])\s*(\d{1,3})\s*$")
MAIL_HEADER_RE = re.compile(r"^\s*(to|subject|attach)\s*:([^|]*)\|", re.I)
# spend estimates without a number in the transcript: amount -> words that justify it
SPEND_ESTIMATES = {10: {"small", "little", "tiny"}, 50: {"big", "generous", "large", "huge"}}


def words_in(needle, text_words):
    """needle's words occur in a row in text_words (each a prefix of the text
    word, so "love" matches "loving"; words under 4 letters must match exactly)."""
    n = norm(needle)
    if not n:
        return False
    for i in range(len(text_words) - len(n) + 1):
        if all(t == w or (len(w) >= 4 and t.startswith(w)) for w, t in zip(n, text_words[i:i + len(n)])):
            return True
    return False


def repeat_title(phrase, text, args, performers=()):
    """(title, None) or (None, reason). Takes the count suffix (" ×N") and the
    {performer} placeholder off before matching the words against the text."""
    phrase = phrase.strip().strip("\"'").strip()
    count = 1
    m = COUNT_RE.search(phrase)
    if m:
        count = int(m.group(1))
        phrase = phrase[:m.start()].strip().rstrip(",.").strip()
        if count < 1:
            return None, "count"
        if count > 1 and count not in numbers_in(text) and not (count == 2 and "twice" in norm(text)):
            return None, "count-not-in-transcript"
    # the model may write the performer's name instead of the placeholder
    for name in performers:
        if norm(name):
            phrase = re.sub(r"(?i)\b%s\b" % re.escape(name), PERFORMER, phrase)
    core = phrase.replace(PERFORMER, " ")
    if PERFORMER in phrase:
        if not norm(core):
            if "name" not in norm(text):
                return None, "performer-no-name"
        elif not phrase_in(core, text, args.phrase_match):
            return None, "phrase-not-in-transcript"
    else:
        if len(norm(phrase)) < 2:
            return None, "phrase-short"
        if not phrase_in(phrase, text, args.phrase_match):
            return None, "phrase-not-in-transcript"
    phrase = re.sub(r"\s+", " ", phrase).strip()
    return (phrase + (" %s%d" % (TIMES, count) if count > 1 else "")), None


def slap_title(phrase, text):
    """(title, count): the text, with " ×N" when the phrase carries a count the
    text names. A count that isn't there is dropped: one slap is enough then."""
    m = COUNT_RE.search(" " + phrase.strip())
    count = int(m.group(1)) if m else 1
    if not (count in numbers_in(text) or (count == 2 and "twice" in norm(text))) or not 1 < count <= MAX_SLAPS:
        count = 1
    title = text[:120]
    if count > 1:
        title = "%s %s%d" % (text[:114].rstrip(), TIMES, count)
    return title, count


def say_title(phrase, text):
    """keywords "a, b/c": every keyword needs one alternative in the text"""
    text_words = norm(text)
    keywords = []
    for kw in phrase.split(","):
        alts = [a.strip().lower() for a in kw.split("/") if norm(a)]
        if not alts:
            continue
        if not any(words_in(a, text_words) for a in alts):
            return None, "say-keyword-not-in-transcript"
        keywords.append("/".join(alts))
    if not keywords or len(keywords) > 4:
        return None, "say-keywords"
    return ", ".join(keywords), None


def answer_title(phrase):
    words = norm(phrase)
    if words in (["yes"], ["no"]):
        return words[0], None
    phrase = re.sub(r"\s+", " ", phrase).strip()
    if not words or len(phrase) > 160:
        return None, "answer"
    return phrase, None


def mail_title(phrase):
    """Canonical "[Attach: …|][To: …|][Subject: …|]body"; needs a body."""
    rest = re.sub(r"\s+", " ", phrase).strip()
    head = {}
    for m in iter(lambda: MAIL_HEADER_RE.match(rest), None):
        head[m.group(1).lower()] = m.group(2).strip()
        rest = rest[m.end():]
    body = rest.strip()
    if not head or not body or len(phrase) > 1000:
        return None, "mail-format"
    if "attach" in head:
        head["attach"] = head["attach"].lower()
        if head["attach"] not in MAIL_ATTACH:
            return None, "mail-attach"
    parts = ["%s: %s" % (k.capitalize(), head[k]) for k in ("attach", "to", "subject") if head.get(k)]
    return " | ".join(parts + [body]), None


def spend_title(amount, text):
    """amount: digits or "?" (int from servers without the schema). Digits not
    in the text pass only as the documented estimates (10 "small", 50 "big")
    when the text names no number at all."""
    amount = str(amount if amount is not None else "").strip()
    if amount == ANY_AMOUNT:
        return ANY_AMOUNT, None
    digits = re.fullmatch(r"\$?\s*(\d+)(?:\s*[a-z$]+)?", amount.lower().replace(",", ""))
    if not digits or int(digits.group(1)) <= 0:
        return None, "amount"
    value, found = int(digits.group(1)), numbers_in(text)
    if value in found:
        return str(value), None
    if not found and SPEND_ESTIMATES.get(value, set()) & set(norm(text)):
        return str(value), None
    return None, "amount-not-in-transcript"


def validate(item, chunk, args, audio_only=False, performers=()):
    """Return (marker dict, None) or (None, reason)."""
    by_i = {c["i"]: c for c in chunk}
    kind = item.get("type")
    if kind not in TYPES or kind not in args.types:
        return None, "type"
    if kind == "gaze" and audio_only:
        return None, "gaze-audio-only"
    try:
        a, b = int(item.get("cue_start")), int(item.get("cue_end"))
    except (TypeError, ValueError):
        return None, "cue"
    if b < a:
        a, b = b, a
    if a not in by_i or b not in by_i or b - a > 6:
        return None, "cue"
    cues = [by_i[i] for i in range(a, b + 1) if i in by_i]
    # include one cue after for "repeat after me:" / phrase on the next line
    after = by_i.get(b + 1)
    text = " ".join(c["text"] for c in cues)
    text_plus = text + (" " + after["text"] if after else "")
    start, end = cues[0]["start"], cues[-1]["end"]
    window = args.window.get(kind, 5.0)
    if kind == "action" and item.get("action") in ACTION_WINDOWS and "action" not in getattr(args, "window_overrides", ()):
        window = ACTION_WINDOWS[item.get("action")]
    end_seconds = end + window
    try:
        until = by_i.get(int(item.get("until_cue") or 0))
    except (TypeError, ValueError):
        until = None
    if until and until["i"] > b:
        if kind in ("action", "gaze"):
            end_seconds = until["end"] + window
        elif kind == "mail":
            end_seconds = max(end_seconds, until["start"])
    marker = {
        "type": kind,
        "seconds": round(start, 2),
        "end_seconds": round(end_seconds, 2),
        "source": text,
    }
    phrase = item.get("phrase") or ""
    fields = {"st.kind": "prompt", "st.check": kind}
    if kind == "repeat":
        title, reason = repeat_title(phrase, text_plus, args, performers)
    elif kind == "say":
        title, reason = say_title(phrase, text_plus)
    elif kind == "answer":
        title, reason = answer_title(phrase)
    elif kind == "mail":
        title, reason = mail_title(phrase)
    elif kind == "spend":
        # the amount lives in the title; the plugin reads it from there
        title, reason = spend_title(item.get("amount"), text_plus)
    elif kind == "gaze":
        target = item.get("target")
        if target not in GAZE_TARGETS:
            return None, "target"
        title, reason = text[:120], None
        fields["st.target"] = target
    else:
        action = item.get("action")
        if action not in ACTIONS:
            return None, "action"
        if getattr(args, "actions", None) and action not in args.actions:
            return None, "action-not-asked-for"
        title, reason = text[:120], None
        fields["st.action"] = action
        if action == "slap_face":
            title, count = slap_title(phrase, text_plus)
            marker["end_seconds"] = round(max(end_seconds, end + SLAP_SEC * count), 2)
    if title is None:
        return None, reason
    marker["title"] = title
    marker["tag"] = "Prompt: " + kind + "".join(" · " + fields[k] for k in ("st.target", "st.action") if k in fields)
    marker["tag_fields"] = fields
    return marker, None


# A gaze eyes_closed and an action eyes_closed this close (seconds) are the
# same "close your eyes" instruction; the gaze variant is kept only when other
# gaze instructions are within EYES_CLOSED_CONTEXT_SEC of it.
EYES_CLOSED_CONTEXT_SEC = 60.0


def is_eyes_closed(m, kind=None):
    """kind: "gaze", "action" or None (either)."""
    fields = m.get("tag_fields") or {}
    if m.get("type") == "gaze" and kind in (None, "gaze"):
        return fields.get("st.target") == "eyes_closed"
    if m.get("type") == "action" and kind in (None, "action"):
        return fields.get("st.action") == "eyes_closed"
    return False


def resolve_eyes_closed(markers, gap=3.0, context=EYES_CLOSED_CONTEXT_SEC):
    """Keep one marker per "close your eyes": if the model returned both a gaze
    eyes_closed and an action eyes_closed within `gap` seconds, keep the gaze
    one when other gaze instructions (another target) are within `context`
    seconds (it belongs to a gaze sequence), else the action one."""
    drop = set()
    gazes = [m for m in markers if is_eyes_closed(m, "gaze")]
    actions = [m for m in markers if is_eyes_closed(m, "action")]
    for g in gazes:
        for a in actions:
            if id(g) in drop or id(a) in drop or abs(g["seconds"] - a["seconds"]) > gap:
                continue
            in_sequence = any(m["type"] == "gaze" and not is_eyes_closed(m)
                              and abs(m["seconds"] - g["seconds"]) <= context for m in markers)
            drop.add(id(a) if in_sequence else id(g))
    return [m for m in markers if id(m) not in drop]


def dedupe(markers, gap=3.0):
    out = []
    for m in sorted(resolve_eyes_closed(markers, gap), key=lambda m: m["seconds"]):
        dup = next((o for o in out if o["tag"] == m["tag"] and abs(o["seconds"] - m["seconds"]) <= gap
                    and (m["type"] != "repeat" or norm(o["title"]) == norm(m["title"]))), None)
        if dup is None:
            out.append(m)
    return out


# a repeat window cut short by the next repeat keeps at least this long
MIN_REPEAT_SEC = 5.0


def sequence_repeats(markers, min_len=MIN_REPEAT_SEC):
    """Repeat windows run one after another: each ends where the next repeat
    starts (but lasts at least min_len). Returns new marker dicts, by start."""
    out = [dict(m) for m in sorted(markers, key=lambda m: m["seconds"])]
    repeats = [m for m in out if m["type"] == "repeat"]
    for cur, nxt in zip(repeats, repeats[1:]):
        if cur["end_seconds"] > nxt["seconds"]:
            cur["end_seconds"] = round(max(nxt["seconds"], cur["seconds"] + min_len), 2)
    return out


def merge_sniffs(markers):
    """Sniff commands in quick succession are one marker, like a stroking
    phase: a sniff that starts before the previous window ends extends it.
    Returns new marker dicts, by start."""
    out, last = [], None
    for m in sorted(markers, key=lambda m: m["seconds"]):
        m = dict(m)
        if m["type"] == "action" and (m.get("tag_fields") or {}).get("st.action") == "sniff":
            if last is not None and m["seconds"] <= last["end_seconds"]:
                last["end_seconds"] = max(last["end_seconds"], m["end_seconds"])
                continue
            last = m
        out.append(m)
    return out


def postprocess(markers):
    return sequence_repeats(dedupe(merge_sniffs(markers)))


# --- commands --------------------------------------------------------------------


def pick_caption(scene, lang):
    caps = scene.get("captions") or []
    if lang:
        caps = [c for c in caps if c["language_code"] == lang] or caps
    return caps[0] if caps else None


def cmd_extract(args):
    stash = Stash(args.stash, args.api_key)
    out = open(args.output, "a", encoding="utf-8")
    stats = {"scenes": 0, "kept": 0, "rejected": {}}
    try:
        for scene in iter_scenes(stash, args.scene, args.limit, getattr(args, "tag", "")):
            cf = scene.get("custom_fields") or {}
            if cf.get("st.markers_extracted_at") and not args.force:
                skip(args, "skip %s (already extracted, --force to redo)" % scene["id"])
                continue
            cap = pick_caption(scene, args.lang)
            if not cap:
                skip(args, "skip %s (no captions)" % scene["id"])
                continue
            try:
                cues = parse_cues(stash.caption(scene["id"], cap["language_code"], cap["caption_type"]))
            except (urllib.error.URLError, ValueError) as e:
                skip(args, "skip %s (caption error: %s)" % (scene["id"], e))
                continue
            markers = []
            audio_only, performers = is_audio_only(scene), performer_names(scene)
            chunks = list(chunk_cues(cues, args.chunk, args.overlap))
            for n, chunk in enumerate(chunks, 1):
                log(args, "scene %s: chunk %d/%d" % (scene["id"], n, len(chunks)))
                try:
                    prompt = render_chunk(chunk, scene.get("title"), "" if args.no_hints else scene.get("details"),
                                          performers=performers, audio_only=audio_only)
                    items = ask_llm(args.llm, args.model, prompt, not args.no_schema, args.timeout)
                except (urllib.error.URLError, KeyError, TimeoutError) as e:
                    log(args, "  llm error: %s" % e)
                    continue
                for item in items:
                    m, reason = validate(item, chunk, args, audio_only, performers)
                    if m:
                        markers.append(m)
                    else:
                        stats["rejected"][reason] = stats["rejected"].get(reason, 0) + 1
            markers = postprocess(markers)
            stats["scenes"] += 1
            stats["kept"] += len(markers)
            only = getattr(args, "actions", None)
            out.write(json.dumps({
                "scene_id": scene["id"],
                "title": scene.get("title") or "",
                "caption": "%s/%s" % (cap["language_code"], cap["caption_type"]),
                "model": args.model,
                **({"actions": only} if only else {}),
                "markers": markers,
            }, ensure_ascii=False) + "\n")
            out.flush()
            print("scene %s: %d candidate markers" % (scene["id"], len(markers)))
    finally:
        out.close()
    print("done: %d scenes, %d candidates, rejected by validation: %s"
          % (stats["scenes"], stats["kept"], json.dumps(stats["rejected"])))
    print("review %s, then run: %s apply %s" % (args.output, sys.argv[0], args.output))


def find_or_create_tag(stash, name, fields, cache, dry):
    if name in cache:
        return cache[name]
    data = stash.gql(
        "query($f: TagFilterType) { findTags(tag_filter: $f) { tags { id name } } }",
        {"f": {"name": {"value": name, "modifier": "EQUALS"}}},
    )
    tags = data["findTags"]["tags"]
    if tags:
        cache[name] = tags[0]["id"]
    elif dry:
        cache[name] = "(new)"
    else:
        data = stash.gql(
            "mutation($i: TagCreateInput!) { tagCreate(input: $i) { id } }",
            {"i": {"name": name, "custom_fields": fields}},
        )
        cache[name] = data["tagCreate"]["id"]
        print("created tag %r" % name)
    return cache[name]


def cmd_apply(args):
    stash = Stash(args.stash, args.api_key)
    cache = {}
    auto_tag = find_or_create_tag(stash, AUTO_TAG, {"st.kind": "auto-marker"}, cache, args.dry_run)
    total = 0
    with open(args.review, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            entry = json.loads(line)
            sid = entry["scene_id"]
            for m in entry.get("markers", []):
                tag_id = find_or_create_tag(stash, m["tag"], m.get("tag_fields", {}), cache, args.dry_run)
                if args.dry_run:
                    print("would create on scene %s: %s @ %.1f–%.1f %r"
                          % (sid, m["tag"], m["seconds"], m["end_seconds"], m["title"]))
                else:
                    stash.gql(
                        "mutation($i: SceneMarkerCreateInput!) { sceneMarkerCreate(input: $i) { id } }",
                        {"i": {
                            "scene_id": sid, "title": m["title"], "seconds": m["seconds"],
                            "end_seconds": m["end_seconds"], "primary_tag_id": tag_id, "tag_ids": [auto_tag],
                        }},
                    )
                total += 1
            # a scan for some actions only doesn't make the scene fully extracted
            if not args.dry_run and not entry.get("actions"):
                stash.gql(
                    "mutation($i: SceneUpdateInput!) { sceneUpdate(input: $i) { id } }",
                    {"i": {"id": sid, "custom_fields": {"partial": {
                        "st.markers_extracted_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                        "st.markers_model": entry.get("model", ""),
                    }}}},
                )
    print("%s %d markers" % ("would create" if args.dry_run else "created", total))


def log(args, msg):
    if args.verbose:
        print(msg, file=sys.stderr)


def skip(args, msg):
    """a skipped scene: always reported when it was asked for by --scene"""
    if args.verbose or args.scene:
        print(msg, file=sys.stderr)


def parse_windows(s):
    w = dict(DEFAULT_WINDOWS)
    for part in filter(None, (s or "").split(",")):
        k, v = part.split("=")
        w[k.strip()] = float(v)
    return w


def parse_resolve(items):
    """["stash.lan:192.168.1.10", ...] -> {"stash.lan": "192.168.1.10"} (like curl --resolve, port optional)"""
    out = {}
    for item in items or []:
        parts = item.split(":")
        if len(parts) == 3:  # curl style host:port:addr
            parts = [parts[0], parts[2]]
        if len(parts) != 2 or not parts[0] or not parts[1]:
            raise SystemExit("--resolve expects HOST:ADDRESS, e.g. stash.lan:192.168.1.10 (got %r)" % item)
        out[parts[0].lower()] = parts[1]
    return out


def install_resolve(mapping):
    """Answers DNS lookups for these host names with fixed addresses. The URL
    keeps the name, so TLS (SNI) and the Host header still say e.g. "stash.lan"."""
    if not mapping:
        return
    real = socket.getaddrinfo

    def getaddrinfo(host, *a, **kw):
        if isinstance(host, str) and host.lower() in mapping:
            host = mapping[host.lower()]
        return real(host, *a, **kw)

    socket.getaddrinfo = getaddrinfo


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--stash", default=os.environ.get("STASH_URL", "http://localhost:9999"))
    p.add_argument("--api-key", default=os.environ.get("STASH_API_KEY", ""))
    p.add_argument("--insecure", action="store_true", help="accept self-signed TLS certificates")
    p.add_argument("--resolve", action="append", metavar="HOST:ADDRESS",
                   help="use this address for a host name that doesn't resolve here, "
                        "e.g. stash.lan:192.168.1.10 (repeatable)")
    p.add_argument("-v", "--verbose", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)

    e = sub.add_parser("extract", help="find candidate markers and write a review file")
    e.add_argument("--llm", default=os.environ.get("LLM_URL", "http://localhost:1234/v1"),
                   help="OpenAI-compatible base URL (LM Studio default)")
    e.add_argument("--model", required=True, help="model id as shown by LM Studio")
    which = e.add_mutually_exclusive_group()
    which.add_argument("--scene", action="append", help="scene id (repeatable); default: all scenes with captions")
    which.add_argument("--tag", default="", help="only scenes with this tag or one of its sub-tags")
    e.add_argument("--limit", type=int, default=0, help="max scenes to process")
    e.add_argument("--lang", default="", help="preferred caption language code")
    e.add_argument("--types", default=",".join(TYPES), help="comma list of types to keep")
    e.add_argument("--actions", default="",
                   help="comma list of actions: keep only these and no other type, e.g. to scan "
                        "extracted scenes (--force) for a new action without repeating their markers")
    e.add_argument("--chunk", type=int, default=40, help="cues per LLM request")
    e.add_argument("--overlap", type=int, default=6, help="cues shared between chunks")
    e.add_argument("--phrase-match", type=float, default=0.85, help="fuzzy match threshold for repeat phrases")
    e.add_argument("--window", default="", help="override check windows, e.g. repeat=8,spend=15")
    e.add_argument("--no-hints", action="store_true", help="don't send the scene description to the model")
    e.add_argument("--no-schema", action="store_true", help="don't send response_format (older servers)")
    e.add_argument("--timeout", type=int, default=600)
    e.add_argument("--force", action="store_true", help="also process scenes already extracted")
    e.add_argument("-o", "--output", default="markers_review.jsonl")

    a = sub.add_parser("apply", help="create markers from a reviewed file")
    a.add_argument("review")
    a.add_argument("--dry-run", action="store_true")

    args = p.parse_args()
    install_resolve(parse_resolve(args.resolve))
    if args.insecure:
        global SSL_CONTEXT
        SSL_CONTEXT = ssl._create_unverified_context()
    if args.cmd == "extract":
        args.types = [t.strip() for t in args.types.split(",") if t.strip()]
        args.actions = [a.strip() for a in args.actions.split(",") if a.strip()]
        unknown = [a for a in args.actions if a not in ACTIONS]
        if unknown:
            raise SystemExit("unknown --actions: %s" % ", ".join(unknown))
        if args.actions:
            args.types = ["action"]
        args.window_overrides = {p.split("=")[0].strip() for p in filter(None, args.window.split(","))}
        args.window = parse_windows(args.window)
        cmd_extract(args)
    else:
        cmd_apply(args)


if __name__ == "__main__":
    main()

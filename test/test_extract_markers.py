"""Offline tests for tools/extract_markers.py (no Stash or LLM needed)."""
import json, sys, types
import os
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
import extract_markers as em

vtt = """WEBVTT

00:00:10.000 --> 00:00:13.000
Good. Now take a deep breath.

00:00:13.500 --> 00:00:16.000
Look into my eyes.

00:00:25.200 --> 00:00:27.000
Now repeat after me:

00:00:27.000 --> 00:00:30.500
<i>I obey and I listen.</i>

00:00:40.000 --> 00:00:44.000
Send me seventy five coins.

00:01:05.000 --> 00:01:08.000
Close your eyes.
"""
cues = em.parse_cues(vtt)
assert len(cues) == 6 and cues[3]["text"] == "I obey and I listen.", cues
assert abs(cues[4]["start"] - 40.0) < 1e-6
srt = "1\n00:00:01,500 --> 00:00:03,000\nHello there\n\n2\n00:00:04,000 --> 00:00:05,000\nSay hi\n"
assert [c["text"] for c in em.parse_cues(srt)] == ["Hello there", "Say hi"]

args = types.SimpleNamespace(types=em.TYPES, window=dict(em.DEFAULT_WINDOWS), phrase_match=0.85)
good = [
  {"type":"gaze","cue_start":2,"cue_end":2,"phrase":"","target":"eyes","action":"","amount":0},
  {"type":"repeat","cue_start":3,"cue_end":3,"phrase":"I obey and I listen","target":"","action":"","amount":0},
  {"type":"spend","cue_start":5,"cue_end":5,"phrase":"","target":"","action":"","amount":75},
  {"type":"action","cue_start":6,"cue_end":6,"phrase":"","target":"","action":"eyes_closed","amount":0},
]
bad = [
  {"type":"repeat","cue_start":3,"cue_end":3,"phrase":"something never said here","target":"","action":"","amount":0},
  {"type":"spend","cue_start":5,"cue_end":5,"phrase":"","target":"","action":"","amount":500},
  {"type":"gaze","cue_start":99,"cue_end":99,"phrase":"","target":"eyes","action":"","amount":0},
  {"type":"gaze","cue_start":2,"cue_end":2,"phrase":"","target":"elbow","action":"","amount":0},
]
ms = []
for it in good:
    m, r = em.validate(it, cues, args); assert m, (it, r); ms.append(m)
for it in bad:
    m, r = em.validate(it, cues, args); assert m is None, it
    assert r
assert ms[1]["title"] == "I obey and I listen" and ms[1]["end_seconds"] == round(27.0 + 6, 2)
assert ms[2]["title"] == "75"
assert len(em.dedupe(ms + [dict(ms[0])])) == 4
# "close your eyes": gaze and action eyes_closed both validate
assert "eyes_closed" in em.GAZE_TARGETS and "eyes_closed" in em.ACTIONS
assert "eyes_closed" in em.RESPONSE_SCHEMA["properties"]["instructions"]["items"]["properties"]["target"]["enum"]
ec_gaze_item = {"type":"gaze","cue_start":6,"cue_end":6,"phrase":"","target":"eyes_closed","action":"","amount":0}
ec_gaze, reason = em.validate(ec_gaze_item, cues, args)
assert ec_gaze and ec_gaze["tag"] == "Prompt: gaze · eyes_closed", reason
assert ec_gaze["tag_fields"] == {"st.kind": "prompt", "st.check": "gaze", "st.target": "eyes_closed"}
ec_action = ms[3]
assert ec_action["tag_fields"]["st.action"] == "eyes_closed"
# both for the same line: one marker. Here the nearest other gaze ("Look into
# my eyes", 13.5 s) is 51.5 s before 65 s: within the 60 s context -> gaze kept
d = em.dedupe([ms[0], ec_action, ec_gaze])
assert [m["type"] for m in d] == ["gaze", "gaze"] and d[1]["tag_fields"]["st.target"] == "eyes_closed", d
d = em.dedupe(ms + [ec_gaze])
assert len(d) == 4 and sum(em.is_eyes_closed(m) for m in d) == 1, d
assert next(m for m in d if em.is_eyes_closed(m))["type"] == "gaze"
# no other gaze instruction around -> the action is kept
d = em.dedupe([ec_action, ec_gaze, ms[1], ms[2]])
assert [m["type"] for m in d if em.is_eyes_closed(m)] == ["action"], d
far = dict(ms[0], seconds=0.0)  # other gaze, but 65 s away
assert [m["type"] for m in em.dedupe([far, ec_gaze, ec_action]) if em.is_eyes_closed(m)] == ["action"]
# order does not matter
assert [m["type"] for m in em.dedupe([ec_gaze, ec_action, ms[0]]) if em.is_eyes_closed(m)] == ["gaze"]
# different instructions (far apart) are both kept
later = dict(ec_action, seconds=ec_gaze["seconds"] + 20)
assert len([m for m in em.dedupe([ec_gaze, later]) if em.is_eyes_closed(m)]) == 2
r = em.render_chunk(cues[:2], "T", "D " * 600)
assert r.startswith("Title: T\nDescription: D") and "Transcript:\n[1] (00:10.0)" in r and len(r) < 1100, r
assert em.parse_llm_json('<think>hmm</think>```json\n{"instructions":[{"type":"gaze"}]}\n```') == [{"type": "gaze"}]
assert list(map(len, em.chunk_cues(list(range(100)), 40, 6))) == [40, 40, 32]
assert em.parse_resolve(["stash.lan:192.168.1.10", "Box:443:10.0.0.2"]) == {"stash.lan": "192.168.1.10", "box": "10.0.0.2"}
try:
    em.parse_resolve(["nocolon"])
    raise AssertionError("bad --resolve accepted")
except SystemExit:
    pass
# --- taxonomy extensions ------------------------------------------------------
assert em.TYPES == ["repeat", "gaze", "action", "spend", "mail", "say", "answer"]
assert em.ACTIONS[-21:-3] == ["blink", "no_blink", "smile", "head_down", "lean_in", "sit", "all_fours",
                            "bow", "salute", "fist", "palms", "turn_around", "drink", "sniff",
                            "slap_face", "kiss_screen", "hand_on_throat", "hug_self"]
assert em.ACTIONS[-3:] == ["edge", "no_orgasm", "orgasm"]
assert em.ACTION_WINDOWS == {"edge": 60, "no_orgasm": 60, "orgasm": 30}
assert len(set(em.ACTIONS)) == len(em.ACTIONS)
assert em.DEFAULT_WINDOWS == {"repeat": 6, "gaze": 5, "action": 5, "spend": 10, "mail": 20, "say": 8, "answer": 6}
item_schema = em.RESPONSE_SCHEMA["properties"]["instructions"]["items"]
assert set(item_schema["required"]) == set(item_schema["properties"]), "strict schema: all properties required"
assert item_schema["properties"]["type"]["enum"] == em.TYPES
assert item_schema["properties"]["action"]["enum"] == em.ACTIONS + [""]
# the few-shot answer validates against its own transcript
few_cues = [{"i": int(m.group(1)), "start": float(m.group(2)) * 60 + float(m.group(3)),
             "end": float(m.group(2)) * 60 + float(m.group(3)) + 4, "text": m.group(4)}
            for m in __import__("re").finditer(r"\[(\d+)\] \((\d+):([\d.]+)\) (.*)", em.FEW_SHOT_USER)]
few = json.loads(em.FEW_SHOT_ASSISTANT)["instructions"]
assert {i["type"] for i in few} >= {"mail", "say", "answer", "repeat", "spend"}
for it in few:
    assert set(it) == set(item_schema["required"]), it
    m, r = em.validate(it, few_cues, args, performers=["Mistress Ana"])
    assert m, (it, r)

c2 = em.parse_cues("""WEBVTT

00:00:01.000 --> 00:00:04.000
Now tell me that you love me.

00:00:05.000 --> 00:00:08.000
Do you want to obey? Say yes.

00:00:10.000 --> 00:00:14.000
Email me a picture of your face, write that you belong to me.

00:00:20.000 --> 00:00:22.000
Send me a small tribute.

00:00:25.000 --> 00:00:27.000
Click send and tribute now.

00:00:30.000 --> 00:00:33.000
Say I obey. Say it five times.

00:00:40.000 --> 00:00:42.000
Say my name.

00:00:45.000 --> 00:00:47.000
Yes Mistress Ana, say it.

00:00:50.000 --> 00:00:52.000
Leave a comment: tell me what you are.

00:00:55.000 --> 00:00:58.000
Give me something generous, send 30 dollars.
""")
def item(type, a, b=None, phrase="", amount="", target="", action="", until=0):
    return {"type": type, "cue_start": a, "cue_end": a if b is None else b, "until_cue": until,
            "phrase": phrase, "target": target, "action": action, "amount": amount}
def ok(it, **kw):
    m, r = em.validate(it, c2, args, **kw)
    assert m, (it, r)
    return m
def rejected(it, reason=None, **kw):
    m, r = em.validate(it, c2, args, **kw)
    assert m is None and (reason is None or r == reason), (it, m, r)

# say: keywords from the instruction, "/" alternatives, all required
m = ok(item("say", 1, phrase="love/adore"))
assert m["title"] == "love/adore" and m["tag"] == "Prompt: say" and m["end_seconds"] == 4 + 8
assert m["tag_fields"] == {"st.kind": "prompt", "st.check": "say"}
assert ok(item("say", 1, phrase="Love, me"))["title"] == "love, me"
rejected(item("say", 1, phrase="love, sorry"), "say-keyword-not-in-transcript")
rejected(item("say", 1, phrase=" , "), "say-keywords")
# answer: yes / no, else the question
m = ok(item("answer", 2, phrase="Yes."))
assert m["title"] == "yes" and m["tag"] == "Prompt: answer" and m["end_seconds"] == 8 + 6
assert ok(item("answer", 2, phrase="Do you want to obey?"))["title"] == "Do you want to obey?"
rejected(item("answer", 2, phrase="  "), "answer")
# mail: header segments + a body; attachments photo / video / any
m = ok(item("mail", 3, phrase="to: me@example.com | Attach: Photo | Subject: Mine |  I belong to you  "))
assert m["title"] == "Attach: photo | To: me@example.com | Subject: Mine | I belong to you", m
assert m["tag"] == "Prompt: mail" and m["end_seconds"] == 14 + 20
assert ok(item("mail", 9, phrase="To: Ana | Subject: Comment | I am yours"))["title"] == "To: Ana | Subject: Comment | I am yours"
rejected(item("mail", 3, phrase="To: me@example.com"), "mail-format")
rejected(item("mail", 3, phrase="To: me@example.com | "), "mail-format")
rejected(item("mail", 3, phrase="I belong to you"), "mail-format")
rejected(item("mail", 3, phrase="Attach: audio | To: x | body"), "mail-attach")
# mail window runs to until_cue's start when that is later than the default
assert ok(item("mail", 3, phrase="To: x | body", until=10))["end_seconds"] == 55.0
assert ok(item("mail", 3, phrase="To: x | body", until=4))["end_seconds"] == 34.0
# held actions run to until_cue's end + window
assert ok(item("action", 1, action="kneel", until=2))["end_seconds"] == 8 + 5
assert ok(item("action", 1, action="drink"))["tag"] == "Prompt: action · drink"
assert ok(item("action", 1, action="sniff"))["tag_fields"] == {"st.kind": "prompt", "st.check": "action", "st.action": "sniff"}
# slaps: the count goes into the title when the transcript names it
slap_text = "Now slap your face three times."
assert em.slap_title("\u00d73", slap_text) == (slap_text + " \u00d73", 3)
assert em.slap_title("x3", slap_text) == (slap_text + " \u00d73", 3)
assert em.slap_title("\u00d75", slap_text) == (slap_text, 1), "a count nobody said"
assert em.slap_title("", slap_text) == (slap_text, 1)
assert em.slap_title("\u00d72", "Slap your cheek twice.")[1] == 2
assert len(em.slap_title("\u00d73", "three " * 60)[0]) <= 120
slap_cues = [{"i": 1, "start": 0.0, "end": 4.0, "text": "Slap your face ten times."}]
m, r = em.validate(item("action", 1, action="slap_face", phrase="\u00d710"), slap_cues, args)
assert m["title"] == "Slap your face ten times. \u00d710" and m["end_seconds"] == 4 + 15, (m, r)
m, r = em.validate(item("action", 1, action="slap_face"), slap_cues, args)
assert m["title"] == "Slap your face ten times." and m["end_seconds"] == 4 + 5, (m, r)
# the action lists in the plugin and here are the same
import re
for path in ("src/prompts/types.ts", "src/ui/setupForm.ts"):
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", path), encoding="utf-8") as f:
        block = re.search(r"PROMPT_ACTIONS = \[(.*?)\] as const", f.read(), re.S).group(1)
    assert re.findall(r'^\s*"(\w+)",', block, re.M) == em.ACTIONS, path
# sniffs in quick succession become one marker, separate ones stay
def act(sec, end, action="sniff"):
    return {"type": "action", "seconds": sec, "end_seconds": end, "title": "x", "tag": "Prompt: action \u00b7 " + action,
            "tag_fields": {"st.kind": "prompt", "st.check": "action", "st.action": action}}
raw = [act(14, 21), act(0, 7), act(2, 9), act(6, 13), act(8, 15, "kneel"), act(40, 47)]
sn = em.postprocess(raw)
assert [(m["tag_fields"]["st.action"], m["seconds"], m["end_seconds"]) for m in sn] == [
    ("sniff", 0, 13), ("kneel", 8, 15), ("sniff", 14, 21), ("sniff", 40, 47)], sn
assert raw[1]["end_seconds"] == 7, "input untouched"
# a longer window inside a shorter one's 3 s duplicate gap isn't lost
assert [m["end_seconds"] for m in em.postprocess([act(0, 7), act(1, 30)])] == [30]
# sensor actions get their own windows (src/prompts/specs.ts DEFAULT_ACTION_WINDOWS)
assert ok(item("action", 1, action="edge"))["end_seconds"] == 4 + 60
assert ok(item("action", 1, action="orgasm"))["end_seconds"] == 4 + 30
# spend: transcript number, estimate for small/big without a number, "?" = viewer picks
assert ok(item("spend", 4, amount="10"))["title"] == "10"
assert ok(item("spend", 5, amount="?"))["title"] == "?"
assert ok(item("spend", 10, amount="30"))["title"] == "30"
assert ok(item("spend", 10, amount="$30"))["title"] == "30"
assert ok(item("spend", 10, amount=30))["title"] == "30"  # servers without the schema
rejected(item("spend", 10, amount="50"), "amount-not-in-transcript")  # a number is there: no estimate
rejected(item("spend", 4, amount="50"), "amount-not-in-transcript")   # "small" -> 10, not 50
rejected(item("spend", 5, amount="20"), "amount-not-in-transcript")
rejected(item("spend", 5, amount=""), "amount")
rejected(item("spend", 5, amount="lots"), "amount")
# repeat count suffix, checked against the transcript; "x5" is normalized
assert ok(item("repeat", 6, phrase="I obey ×5"))["title"] == "I obey ×5"
assert ok(item("repeat", 6, phrase="I obey x5"))["title"] == "I obey ×5"
assert ok(item("repeat", 6, phrase="I obey ×1"))["title"] == "I obey"
rejected(item("repeat", 6, phrase="I obey ×7"), "count-not-in-transcript")
# {performer}: "say my name" needs no transcript match for the name
assert ok(item("repeat", 7, phrase="{performer}"))["title"] == "{performer}"
rejected(item("repeat", 1, phrase="{performer}"), "performer-no-name")
assert ok(item("repeat", 8, phrase="Yes {performer}"))["title"] == "Yes {performer}"
# the performer's name written out becomes the placeholder
assert ok(item("repeat", 8, phrase="Yes Mistress Ana"), performers=["Mistress Ana"])["title"] == "Yes {performer}"
assert ok(item("repeat", 8, phrase="Yes Mistress Ana"))["title"] == "Yes Mistress Ana"
rejected(item("repeat", 8, phrase="Yes {performer}, I kneel"), "phrase-not-in-transcript")

# audio-only scenes: gaze is dropped, actions stay
audio_scene = {"files": [{"path": "/media/a/Session 4.MP3", "duration": 600}]}
video_scene = {"files": [{"path": "/media/a/clip.mp4", "duration": 600}]}
assert em.is_audio_only(audio_scene) and not em.is_audio_only(video_scene)
assert not em.is_audio_only({"files": []}) and not em.is_audio_only({})
assert em.is_audio_only({"files": [{"path": "x.opus"}, {"path": "y.flac"}]})
assert not em.is_audio_only({"files": [{"path": "x.opus"}, {"path": "y.mkv"}]})
gz = {"type": "gaze", "cue_start": 2, "cue_end": 2, "phrase": "", "target": "eyes", "action": "", "amount": 0}
assert em.validate(gz, cues, args, audio_only=True) == (None, "gaze-audio-only")
assert em.validate(gz, cues, args, audio_only=False)[0]
assert em.validate(good[3], cues, args, audio_only=True)[0]
r = em.render_chunk(cues[:1], "T", "D", performers=["Ana"], audio_only=True)
assert "Performer: Ana" in r and "Audio only" in r, r
assert "Audio only" not in em.render_chunk(cues[:1], "T", "D")
assert "performers { name }" in em.SCENE_FIELDS and "files { path duration }" in em.SCENE_FIELDS

# repeat windows run one after another (min 5 s), other types are untouched
def rep(sec, end, title="a b"):
    return {"type": "repeat", "seconds": sec, "end_seconds": end, "title": title, "tag": "Prompt: repeat"}
seq = em.sequence_repeats([rep(20, 30, "c d"), rep(0, 12), rep(8, 18, "e f"),
                           {"type": "action", "seconds": 9, "end_seconds": 40, "title": "x", "tag": "t"}])
assert [(m["seconds"], m["end_seconds"]) for m in seq if m["type"] == "repeat"] == [(0, 8), (8, 18), (20, 30)], seq
assert next(m for m in seq if m["type"] == "action")["end_seconds"] == 40
assert [m["end_seconds"] for m in em.sequence_repeats([rep(0, 12), rep(2, 10, "c d")])] == [5, 10]
pp = em.postprocess([rep(0, 12), rep(1, 12), rep(8, 18, "e f")])  # dedupe, then sequence
assert [(m["seconds"], m["end_seconds"]) for m in pp] == [(0, 8), (8, 18)], pp

# --scene: one scene by id, missing ids are skipped
class FakeStash:
    def __init__(self):
        self.calls = []
    def gql(self, query, variables=None):
        self.calls.append((query, variables))
        sid = (variables or {}).get("id")
        return {"findScene": {"id": sid, "title": "t", "captions": []} if sid == "42" else None}
fs = FakeStash()
assert [s["id"] for s in em.iter_scenes(fs, ["42"], 0)] == ["42"]
assert len(fs.calls) == 1 and "findScene" in fs.calls[0][0] and fs.calls[0][1] == {"id": "42"}
import contextlib, io
with contextlib.redirect_stderr(io.StringIO()) as err:
    assert [s["id"] for s in em.iter_scenes(fs, ["7", "42"], 1)] == ["42"]
assert "scene 7: not found" in err.getvalue()
# extract --scene 42 end to end (fake stash + LLM): audio-only drops gaze,
# repeats get sequenced, the performer reaches the prompt
import tempfile
class SceneStash:
    def __init__(self, url, key):
        pass
    def gql(self, query, variables=None):
        assert variables == {"id": "42"}, variables
        return {"findScene": {"id": "42", "title": "t", "details": "", "custom_fields": {},
                              "files": [{"path": "/m/s.m4a", "duration": 99}], "performers": [{"name": "Ana"}],
                              "captions": [{"language_code": "en", "caption_type": "srt"}]}}
    def caption(self, sid, lang, ctype):
        return vtt
prompts = []
def fake_llm(base, model, text, use_schema, timeout):
    prompts.append(text)
    return [good[0], dict(good[1], cue_end=3), good[3],
            {"type": "repeat", "cue_start": 4, "cue_end": 4, "phrase": "I obey and I listen", "until_cue": 0}]
real = em.Stash, em.ask_llm
em.Stash, em.ask_llm = SceneStash, fake_llm
try:
    with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()):
        out = os.path.join(d, "r.jsonl")
        em.cmd_extract(types.SimpleNamespace(
            stash="x", api_key="", scene=["42"], limit=0, force=False, lang="", chunk=40, overlap=6,
            no_hints=False, no_schema=False, llm="x", model="m", timeout=1, verbose=False, output=out,
            types=em.TYPES, window=dict(em.DEFAULT_WINDOWS), phrase_match=0.85))
        rows = [json.loads(l) for l in open(out, encoding="utf-8")]
finally:
    em.Stash, em.ask_llm = real
assert len(prompts) == 1 and "Performer: Ana" in prompts[0] and "Audio only" in prompts[0]
assert len(rows) == 1 and rows[0]["scene_id"] == "42"
got = [(m["type"], m["seconds"], m["end_seconds"]) for m in rows[0]["markers"]]
assert got == [("repeat", 25.2, 27.0 + 6), ("action", 65.0, 73.0)], got

# --tag: scenes by tag (with sub-tags) and captions
class TagStash:
    def __init__(self, tags):
        self.tags, self.filters = tags, []
    def gql(self, query, variables=None):
        if "findTags" in query:
            return {"findTags": {"tags": self.tags}}
        self.filters.append(variables["s"])
        page = variables["f"]["page"]
        return {"findScenes": {"scenes": [{"id": "5", "captions": [{}]}] if page == 1 else []}}
ts = TagStash([{"id": "9", "name": "Some tag"}])
assert [s["id"] for s in em.iter_scenes(ts, None, 0, "Some tag")] == ["5"]
assert ts.filters[0] == {"captions": {"value": "", "modifier": "NOT_NULL"},
                         "tags": {"value": ["9"], "modifier": "INCLUDES", "depth": -1}}
ts = TagStash([])
assert [s["id"] for s in em.iter_scenes(ts, None, 0)] == ["5"] and "tags" not in ts.filters[0]
try:
    list(em.iter_scenes(ts, None, 0, "nope"))
    raise AssertionError("unknown tag accepted")
except SystemExit:
    pass
# --actions: only those are kept
only = types.SimpleNamespace(**dict(vars(args), types=["action"], actions=["sniff"]))
assert em.validate(item("action", 1, action="sniff"), c2, only)[0]
assert em.validate(item("action", 1, action="kneel"), c2, only) == (None, "action-not-asked-for")
assert em.validate(item("answer", 2, phrase="yes"), c2, only) == (None, "type")
# apply: a scan for some actions doesn't mark the scene as extracted, a full one does
class ApplyStash:
    calls = []
    def __init__(self, url, key):
        pass
    def gql(self, query, variables=None):
        self.calls.append(query.split("{ ", 1)[1].split("(")[0])
        return {"findTags": {"tags": [{"id": "1", "name": "t"}]}}
real_stash = em.Stash
em.Stash = ApplyStash
try:
    for extra, marked in (({"actions": ["sniff"]}, 0), ({}, 1)):
        ApplyStash.calls = []
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()):
            path = os.path.join(d, "r.jsonl")
            with open(path, "w", encoding="utf-8") as f:
                f.write(json.dumps(dict({"scene_id": "5", "markers": [act(0, 7)]}, **extra)) + "\n")
            em.cmd_apply(types.SimpleNamespace(stash="x", api_key="", review=path, dry_run=False))
        assert ApplyStash.calls.count("sceneMarkerCreate") == 1, ApplyStash.calls
        assert ApplyStash.calls.count("sceneUpdate") == marked, ApplyStash.calls
finally:
    em.Stash = real_stash
print("OK")

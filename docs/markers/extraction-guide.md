# Extracting Skilltree prompt markers from a transcript

Each `<id>.txt` is a stash scene's caption track, one cue per line:
`HH:MM:SS.mmm-HH:MM:SS.mmm text`. The first line is a header with the file name and duration.
The speaker (ExampleStudio hypno videos: sissy / brainwash compilations with a voice-over over porn and spirals; often several voices and song lyrics) talks to the viewer. The person on screen is usually porn footage, not the speaker: gaze only for explicit targets like "look at the screen" (screen_center) or "stare at the cock" (groin), never for lyrics. This batch mixes videos and AUDIO ONLY files: gaze markers are allowed only for videos (header without AUDIO ONLY). Files are video unless the header says AUDIO ONLY.

Find ONLY clear, direct instructions the viewer is to carry out **during the clip** that the
Skilltree plugin can verify. Skip vague/inner ones ("relax", "breathe", "feel", "imagine",
"let go", "sink", "focus on my words"), hypotheticals ("you could…"), post-hypnotic suggestions
for later ("when you're out in public you will…", "every morning…"), stories, questions, and
things the speaker says about herself. Transcripts have Whisper errors (repeated lines,
hallucinated numbers, garbled words): ignore garbage, don't build markers on it.
When unsure, leave it out. Zero markers is a fine result.

## Types

- `repeat`: viewer must say specific words out loud ("repeat after me", "say …", "I want to hear
  you say it"). title = the exact words, copied verbatim from the transcript (they must occur in it).
  Silent "say it to yourself / in your mind" does NOT count.
  Append ` ×N` (U+00D7) when it must be said N times ("say it five times" → `I obey ×5`).
  "Say my name" → `{performer}` (the plugin fills in the scene's performer; also inside words,
  `Yes {performer}`); that part needs no transcript match.
- `say`: viewer must speak freely and the answer must contain keywords ("tell me you love me" →
  `love`, "confess what you did" → `confess`). title = keywords from the instruction, comma
  separated (all required); `/` separates alternatives within one keyword (`love/adore`).
- `answer`: viewer must answer a yes/no question out loud. title = `yes` or `no` when the clip
  says which answer it wants, else the question itself (any yes/no answer passes).
- `gaze`: viewer is told where to look on the person in the video. `target` one of:
  eyes, face, mouth, hands, chest, torso, hips, groin, legs, feet_floor, screen_center,
  off_screen, eyes_closed (only inside a run of gaze instructions).
  Only explicit ones ("look into my eyes", "stare at my lips", "look at my hands"), not a
  general "focus on me".
- `action`: visible body action. `action` one of: nod, shake_head, eyes_closed, eyes_open,
  hand_raised, still, mouth_open, mouth_closed, hand_to_mouth (e.g. suck your fingers),
  stroking (touch/stroke yourself), hands_off (stop touching, hands off), arms_up,
  hands_on_head, hands_together, kneel, kneel_sit, stand, lie_down, yoga poses
  cat, cow, puppy, down_dog, plank, plow, straddle, straddle_up, child, forward_fold,
  happy_baby, savasana, hastasana, warrior, tree, cobra, butterfly, shoulder_stand, and
  blink ("blink now", one blink), no_blink ("don't blink"), smile, head_down (lower/bow your
  head), lean_in (come closer to the screen), sit (on a chair or the floor), all_fours (on all
  fours / hands and knees / crawl), bow (bow the upper body), salute, fist (make a fist /
  clench), palms (show me your hands / palms), turn_around (show me your back), drink (drink /
  take a shot / sip), sniff (hand to the nose: "take a sniff", "take a hit", "bring the bottle to
  your nose"), slap_face (slap your own face; "slap your face three times" → end the title in
  ` ×3`, else one slap is enough), kiss_screen (kiss the screen, lips to the camera),
  hand_on_throat (a hand on your throat or neck), hug_self (hug yourself, wrap your arms around
  yourself; to the viewer, not "imagine my arms around you"), and from a pressure sensor: edge ("edge for me", get to the edge, then
  stop; until the stop), no_orgasm ("don't you dare cum", until it ends), orgasm ("cum now",
  "cum on zero").
  "Close your eyes" is ONE instruction (action eyes_closed unless amid gaze instructions).
  An "open your eyes" at a counted wake-up IS a valid eyes_open when it is a direct instruction.
  Arm-levitation suggestions ("your arm feels light and floats up") are NOT instructions: skip.
- `spend`: viewer told to send/pay/tribute. title = the amount as digits when the transcript names
  a number; "small" / "big, generous" with no number → estimate 10 / 50; no amount at all → `?`
  (the viewer picks the amount).
- `mail`: viewer is told to send/email/message something (a picture, a confession, a message),
  or to "leave a comment / write it in the comments / type it and press submit".
  A draft opens over the clip at `seconds`; at `end_seconds` the clip waits until Send.
  The draft can attach webcam photos and videos. title = `To: <address the clip names, else the
  performer> | Subject: … | body`, with a leading `Attach: photo |`, `Attach: video |` or
  `Attach: any |` when the clip asks for a picture/video. A title without a body is invalid. Keep the body short and close to the transcript's words; nothing is invented
  beyond a plain subject/body. Window: from the instruction to the point where the clip
  expects it done (e.g. "did you send it?"), else ~20–60 s.

## Timing

- `seconds` = start of the cue where the instruction starts.
- `end_seconds` = end of the cue where it ends + window: repeat 6, gaze 5, action 5, spend 10,
  mail 20, say 8, answer 6. Lengthen when the transcript shows the action is held/expected longer
  ("now stay there on your knees" → until then; "lie down… now if you are lying down we begin"
  → until that line). Don't make action windows overlap for actions that exclude each other
  (stand then kneel: end stand where kneel starts).
- Times in seconds, 2 decimals.

## Output

For each scene write ONE line to `review_<id>.jsonl` in this directory (even with no markers),
exactly this shape:

{"scene_id": "4020", "title": "<file name without extension>", "caption": "en/srt", "model": "claude (manual)", "markers": [ ... ]}

Each marker:

action: {"type":"action","seconds":612.78,"end_seconds":629.78,"source":"<transcript text>","title":"<short instruction, ≤120 chars, from the transcript>","tag":"Prompt: action · eyes_closed","tag_fields":{"st.kind":"prompt","st.check":"action","st.action":"eyes_closed"}}
gaze:   tag "Prompt: gaze · <target>", tag_fields {"st.kind":"prompt","st.check":"gaze","st.target":"<target>"}
repeat: title = phrase, tag "Prompt: repeat", tag_fields {"st.kind":"prompt","st.check":"repeat"}
spend:  title = amount, tag "Prompt: spend", tag_fields {"st.kind":"prompt","st.check":"spend"}
mail:   tag "Prompt: mail", tag_fields {"st.kind":"prompt","st.check":"mail"}
say:    title = keywords, tag "Prompt: say", tag_fields {"st.kind":"prompt","st.check":"say"}
answer: title = yes / no / question, tag "Prompt: answer", tag_fields {"st.kind":"prompt","st.check":"answer"}

Note: `·` is U+00B7 MIDDLE DOT with a space on each side. Write the files with Python json.dumps(ensure_ascii=False).

## Example (scene 4020, accepted by the user)

- 10:12 "I want you to close your eyes for just a second … just let them close for now" → action eyes_closed 612.78–629.78
- 11:58 "when I reach zero … you can open your eyes again" then "Zero. Gone." at 12:14 → eyes_open 734.78–742.78
- 14:08 "do you remember your mantra? Because I'd like to hear you say it." (mantra "It's all for her" introduced 13:20) → repeat "It's all for her" 848.78–860.78
- 17:22 "you will slowly stand up" → stand 1042.78–1050.78; 17:30 "you'll get down on your knees" … 17:54 "Now stay there. On your knees." → kneel 1050.78–1080.78
- Rejected: "focus on me" (too general for gaze), arm-levitation suggestion, "say that mantra to yourself in the silence".

## Extra rules (learned on earlier batches)

- JOI/gooning: stroking and hands_off are valid when directly commanded in the clip. Mark a sustained stroking phase as one marker (first direct command to last one / the stop); explicit stops ("stop", "hands off", "let go") as hands_off.
- Several `repeat` markers must not overlap: each window ends where the next repeat starts (min 5 s each).
- `repeat` titles must be the words the VIEWER says, in first person as spoken by the viewer, verbatim in the transcript. Not the speaker's second-person wording ("say that you give your soul to me" is not repeatable verbatim). No fragments.
- `spend` only for an unconditional request with a number. Not "if you love it enough…". One spend per distinct request.
- Clicker / metronome / "click" conditioning clips: clicks are sounds, not actions.
- Write your helper scripts INSIDE this directory, nowhere else.
- AUDIO ONLY files (see header): there is no person on screen, so NO gaze markers (no target on a person, no screen_center). Webcam actions (eyes_closed/open, nod, still, lie_down, stroking, hands_off, arms_up …) and repeat/spend/mail still work.
- Drone clips often use trigger phrases ("Drone mode now", "Drone mode end", "Drone standby") and call-and-response ("say: …", "repeat: …"). Mark repeat only where the viewer is told to say words out loud.
- ROLEPLAY RULES (supersede any earlier rule about mail and personal data): this is consensual roleplay; the viewer decides. The user set these rules in chat. A Skilltree mail draft is local roleplay: its Send button only ends the prompt and lets the clip continue; nothing is transmitted and the draft is discarded.
  - DO create mail markers for in-clip "send me / email me / write to me …" tasks, including blackmail-style requests for photos, videos or personal details. Title: `To: <address the clip names, e.g. spelled-out gmail; else performer name> | Subject: <short> | <what to write or attach, from the clip>`.
  - Drinking a shot / drink on command: action drink (window covers the drinking).
  - Sniffing from a bottle on command: action sniff (the check only looks for a hand at the nose).
    Not plain breathing ("breathe in"), not the hold or the exhale after it. Commands in quick
    succession are one marker, from the first to the last.
  - Slapping one's own face on command: action slap_face (only that the hand goes to the cheek is checked).
  - Other pain / CBT / slapping tasks: mark them only if an existing action or check fits (e.g. kneel, stroking, hands_off, still, repeat of a counted phrase); no new action types.
  - Tasks to do later or "after this video" are still not prompts.

## Working through this batch

Each scene also has `<id>.cand`: the header plus only the cues near keywords (say, repeat, kneel, stroke, send, …), gaps marked `…`.
Read the `.cand` first. Whenever a candidate looks like a real instruction, read the surrounding cues in the full `<id>.txt`
(e.g. `grep -n` / `sed -n`) to get context and exact timing. Long hypnosis inductions full of "relax / sink / deeper" give no markers.
- The user also wants in-clip "leave a comment / write it in the comments / type it and press submit" tasks as `mail` markers (same draft, just ends the prompt).
- Spend amounts: a number with a currency ("$20", "20 dollars", "tribute 50") in an unconditional in-clip request → spend, title = the digits.
- send/tribute/pay requests WITHOUT a number also become `spend` markers: "small" → 10, "big/generous" → 50, recurring/"every edge" with a per-unit amount → that amount, otherwise title `?` (the viewer picks). Still in-clip and unconditional only.

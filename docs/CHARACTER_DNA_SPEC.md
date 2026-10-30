# Character DNA specification

Status: **architecture frozen** (version 3.4, 2026-10-30), **amended 3.5** (2026-10-30, operator
decisions D46–D47 after step 1B: face sides stated explicitly, outfits inherited across scenes).
Decisions D1–D47 are final for Phase 1; no new design requirement is added before step 1A. Specification only: nothing here is implemented
unless it is marked **(exists)** with a file reference. Section 14.1 was re-verified against the code
and the Conan v3 data on the freeze day (gate D33). Section 12 records every decision and what changed.

## 1. Goals and non-goals

### Goals

1. A character looks like the same character in every first frame, through the clip and across cuts:
   same face, hair, proportions, outfit and signature props, unless the story changes them on purpose.
2. One authoritative source per fact. Prompts, lints, checks and the Studio read the same record.
3. Nothing invented counts as true. A value is used for production only after the operator approved
   it, and its source is recorded.
4. Checks judge only what the image shows. A hidden, tiny or off-frame attribute is never a failure.
5. Reference images are regenerated only when something they depend on changed.

**What is promised when.** Until the intra-clip check (9.6) runs, the system checks first frames only;
consistency through a clip is a goal, not a guarantee. With that check, the system detects drift on
sampled frames; it does not prevent it.

### Non-goals

- A character library shared across projects (Phase 3).
- Voice and lip-sync quality (the existing voice text lock is kept).
- Automatic regeneration or rejection: checks recommend, the operator decides.
- User accounts: the Studio has one operator role (admin token); approvals record `operator` and a time.

### Evidence that motivates it

| Failure (Conan v3, 2026-10-29/30) | Cause in the current model |
|---|---|
| Kogoro from behind drawn with long hair (shot 6.3) | one front-view reference; nothing describes the back |
| Conan's watch on the right wrist (14.1) | the rule lives inside free outfit text; nothing marks it fixed or checks it |
| Conan's height against adults changes between shots | no structured proportion or relation between characters |
| A close-up gets shoe colours, a wide shot gets eyebrow detail | `immutable_traits` is one string pasted into every prompt |
| Drift inside a clip after frame 0 | no identity lock in the image-to-video prompt, and nothing checks frames after the first (docs/evidence/muse2api/2026-10-29-consistency-p0-audit.md lists "a short, motion-only prompt reduces in-clip drift" as not proven) |

## 2. Domain model

| Layer | Scope | Authoritative store |
|---|---|---|
| Character core | character | profile `identity`, `personality`, `performance`, `voice` |
| Visual identity | character | profile `physical`, `face`, `hair` |
| Appearance variants | outfit, prop design | profile `outfits[]`, `signature_props[]` |
| Reference assets | image | profile `references[]` in typed mode, the entry's `reference_asset_ids` in legacy mode (6.7) |
| DNA rules | character | profile `rules[]` |
| Shot camera | shot | `shots.shot_size`, `shots.camera_angle` **(exist)** |
| Shot state | shot | `shots.shot_state` (new, 8.1): intent and one state per character, with a read-only legacy adapter (14.4) |
| Scene entry state | scene | `scenes.entry_state` (new, 8.2): how the scene starts (continuation or new sequence) |
| Screen direction | character in a scene | `shots.screen_direction` **(exists, migration 0015)**, carried within the scene |
| Continuity facts | scene | `shots.continuity_state` **(exists, migration 0013)**, carried within the scene |

A character is identified by its Story Bible `code_name` (`char_conan_edogawa`), never by its name.

### 2.1 Camera, orientation and direction: one meaning per field

| Field | Level | Meaning | Values |
|---|---|---|---|
| `camera_angle` | shot | camera viewpoint, one value from three kinds (exists, `script_v2.py` `CAMERA_ANGLES`): **height** `eye_level`, `low` (looks up), `high` (looks down), `overhead` (straight down); **roll** `dutch` (tilted frame, height unstated); **point of view** `pov` (through a character's eyes) | `eye_level`, `low`, `high`, `overhead`, `dutch`, `pov` |
| `shot_size` | shot | framing (exists) | `extreme_wide` … `extreme_close_up` |
| `intent` | shot | what the shot is for (8.1) | `environment_establishing`, `character_group`, `action_wide`, `dialogue`, `close_up`, `prop_insert` |
| `camera_view.angle` | character | which side of the character's **body** the camera sees | `front`, `three_quarter`, `profile`, `back`, `unknown` |
| `camera_view.visible_side` | character | for `three_quarter` and `profile`: which **anatomical** side of the character's body faces the camera (`character_left` = the character's own left side) | `character_left`, `character_right`, `none` |
| `head_turn` | character | where the nose and face point, **relative to the character's own body**: `toward_character_left` = the face turns toward the character's own left | `forward`, `toward_character_left`, `toward_character_right`, `over_shoulder_left`, `over_shoulder_right`, `unknown` |
| `screen_position` | character | where the character stands in the frame, viewer's left/right | `screen_left`, `center`, `screen_right`, `unknown` |
| `eyeline.direction` | character | where the eyes point in the frame | `screen_left`, `screen_right`, `camera`, `up`, `down`, `unknown` |
| `eyeline.target` | character | what the eyes look at | a character code, a prop id, a set element (text), `none` or `unknown` |
| `movement_direction` | character | where the character moves in the frame | `screen_left`, `screen_right`, `toward_camera`, `away_from_camera`, `stationary`, `unknown` |

- `camera_angle` stays one field for compatibility; a combination (a low dutch angle) cannot be
  stated and is written in the composition instead. A `pov` shot names its viewpoint in
  `shot_state.pov` (8.1.1), set by the operator and never inferred; the POV character has no
  `camera_view`.
- **Left and right** are the character's own sides for body parts, props and `visible_side`; they are
  the viewer's sides (`screen_*`) for position, eyeline and movement. Field names say which.
- Body orientation is given by `camera_view` (`front` = body toward the camera, `back` = away); there is
  no second "facing" field. `camera_view` states the body relative to the camera, `head_turn` the head
  relative to the body; the face view (8.4) is derived from both.
- **Face sides (D46).** The side of a face view is the **anatomical side of the face that the camera
  sees** (`character_left` = the character's left cheek), never the way the nose points and never a side
  of the screen. A character whose body faces the camera and who turns toward their own left shows the
  camera their right cheek (`three_quarter`, `character_right`); turning toward their own right shows the
  left cheek. Face-sheet panels are named by the same anatomical side: `left_profile`,
  `right_profile`, `left_three_quarter`, `right_three_quarter` (6.2).
- **Unknown stays unknown.** Nothing infers `camera_view` or `head_turn` from `screen_direction`; a value
  that the data does not establish is `unknown`, never a guessed default.

## 3. Character DNA schema

`CharacterDnaV2`, a strict Pydantic model (`extra="forbid"`, enums, lengths) checked on every Story
Bible upsert; a failure is a 422 naming the field path. Leaf strings are short visual English that can
be quoted in a prompt. Empty or `null` means **missing**, never "use a default".

### 3.1 Example (passes the strict model)

Conan's look follows the project target stated by the operator (14.5): spiky black hair, navy blazer,
grey shorts. The fan-wiki values stored in the project today (dark brown hair, blue blazer, light blue
shorts) are kept as alternatives. Every non-empty content field is `proposed`; explicitly missing
fields remain `missing`. Nothing is approved until the operator
confirms the profile and a canonical image (13.1). Every non-empty field has a provenance record (5.1).

```jsonc
{
  "schema_version": 2,
  "versions": {"profile": 1, "visual": 1, "canonical_revision": 0},
  "fingerprints": {"visual": null, "outfits": {"episode": null}},     // null until something is approved (7)
  "identity": {
    "canonical_name": "Conan Edogawa", "aliases": ["Shinichi Kudo (shrunk)"],
    "story_age": 17, "visual_age": 7, "gender": "male", "role": "main",
    "summary": "small boy detective with oversized round glasses",
    "canonical_version": "Detective Conan TV anime, project Conan v3"
  },
  "physical": {
    "height_cm": null, "head_to_body": 4.0,
    "height_relations": [{"relative_to": "char_ran_mori", "ratio": null, "anchor": "top of head at her lower chest"}],
    "body_type": "small 7-year-old boy", "shoulders": "narrow", "limbs": "short arms and legs",
    "skin_tone": "fair", "posture": "upright and alert"
  },
  "face": {
    "signature": "small round child face, soft cheeks, small nose",
    "eyes": {"shape": "large, round", "color": "blue"},
    "brows": null, "nose": "small", "mouth": null, "jaw_chin": null, "ears": null, "marks": []
  },
  "hair": {
    "color": "black", "length": "short", "style": "spiky", "texture": "spiky", "bangs": "spiky fringe",
    "signature_strands": [], "views": {"front": null, "three_quarter": null, "profile": null, "back": null}
  },
  "personality": {"core_traits": ["analytical", "calm", "quietly cocky"], "temperament": "composed"},
  "performance": {
    "expression_baseline": "calm, observant",
    "expressions": {"thinking": {"eyes": "narrowed", "brows": "lowered", "mouth": "closed", "intensity": "medium"}},
    "movement": {"posture": "upright", "walk": "quick small steps", "gestures": ["points with the index finger"]},
    "acting": "plays the innocent child around adults"
  },
  "voice": "",
  "outfits": [
    {"id": "episode", "name": "Conan v3 outfit", "version": 1, "signature": true,
     "upper": "white shirt, red bow tie", "outerwear": "navy blazer", "lower": "grey shorts",
     "footwear": "red sneakers with white trim", "palette": ["navy", "white", "red", "grey"],
     "back_view": null, "details": [], "variations": []}
  ],
  "active_outfit_id": "episode",
  "signature_props": [
    {"id": "glasses", "prop_code": null, "description": "large black-rimmed glasses",
     "ownership": "always_owned", "default_anchor": {"body_part": "face", "side": "center"},
     "outfit_ids": null, "version": 1},
    {"id": "watch", "prop_code": "prop_tranq_watch", "description": "silver wristwatch",
     "ownership": "always_owned", "default_anchor": {"body_part": "wrist", "side": "left"},
     "outfit_ids": null, "version": 1}
  ],
  "rules": [],
  "references": [],
  "sources": {
    "src_operator_conan_design": {
      "type": "operator", "channel": "prompt",
      "quote": "Conan Edogawa: small 7-year-old boy, spiky black hair, blue eyes, large black-rimmed glasses; wearing red bow tie, navy blazer, white shirt, gray shorts, red sneakers with white trim, silver watch on the left wrist.",
      "stated_at": null,
      "captured_at": "2026-10-30",
      "captured_from": "operator character prompt from an earlier conversation, forwarded in the draft-3 review"
    },
    "src_wiki_conan": {
      "type": "wiki", "url": "https://www.detectiveconanworld.com/wiki/Conan_Edogawa", "captured_at": "2026-10-30",
      "quote": "Conan has dark brown hair which mostly hangs downwards just above his blue eyes"
    },
    "src_ai_research_2026_10_30": {
      "type": "ai", "captured_at": "2026-10-30",
      "note": "wiki research subagent: values marked inferred, not stated on the wiki"
    }
  },
  "provenance": {
    "identity.canonical_name":   {"status": "proposed", "source_id": "src_wiki_conan"},
    "identity.aliases":          {"status": "proposed", "source_id": "src_wiki_conan"},
    "identity.story_age":        {"status": "proposed", "source_id": "src_wiki_conan", "quote": "Age: 6-7 (physically; actually 16-17)"},
    "identity.visual_age":       {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "7-year-old"},
    "identity.gender":           {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "boy"},
    "identity.role":             {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "identity.summary":          {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "identity.canonical_version":{"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "physical.height_cm":        {"status": "missing", "note": "the wiki infobox says 75 cm; rejected as implausible"},
    "physical.head_to_body":     {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "physical.height_relations.char_ran_mori": {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "physical.body_type":        {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "small 7-year-old boy"},
    "physical.shoulders":        {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "physical.limbs":            {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "physical.skin_tone":        {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "physical.posture":          {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "face.signature":            {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "face.eyes.shape":           {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "face.eyes.color":           {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "blue eyes"},
    "face.nose":                 {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "hair.color":                {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "spiky black hair",
                                  "alternatives": [{"value": "dark brown", "source_id": "src_wiki_conan"}]},
    "hair.length":               {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "hair.style":                {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "spiky black hair"},
    "hair.texture":              {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "spiky black hair"},
    "hair.bangs":                {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "personality.core_traits":   {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "personality.temperament":   {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "performance.expression_baseline": {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "performance.expressions.thinking": {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "performance.movement":      {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "performance.acting":        {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "outfits.episode.name":      {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "outfits.episode.upper":     {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "red bow tie, white shirt"},
    "outfits.episode.outerwear": {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "navy blazer",
                                  "alternatives": [{"value": "blue single-button blazer with a gold button", "source_id": "src_wiki_conan"}]},
    "outfits.episode.lower":     {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "gray shorts",
                                  "alternatives": [{"value": "light blue shorts", "source_id": "src_wiki_conan"}]},
    "outfits.episode.footwear":  {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "red sneakers with white trim"},
    "outfits.episode.palette":   {"status": "proposed", "source_id": "src_ai_research_2026_10_30", "note": "derived from the outfit fields"},
    "outfits.episode.signature": {"status": "proposed", "source_id": "src_ai_research_2026_10_30"},
    "signature_props.glasses":   {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "large black-rimmed glasses"},
    "signature_props.watch":     {"status": "proposed", "source_id": "src_operator_conan_design", "quote": "silver watch on the left wrist"}
  }
}
```

### 3.2 Field rules

- `story_age`, `visual_age`: integers (years); `visual_age` drives the drawing.
- `height_cm`: number or `null`. A relation's `ratio` is `height(this) / height(other)` measured on
  approved turnarounds at the same scale (6.2); until measured it is `null` and only `anchor` is used.
  Ratios are never measured on perspective shots.
- `head_to_body`: `2.0`–`9.0` heads.
- `hair.views`: `front`, `three_quarter`, `profile`, `back`; `front` and `back` are required for
  readiness, the others when a sheet shows them.
- Facial fields left `null` are filled only from an approved canonical image (6.5).

## 4. Outfit and prop schema

### 4.1 Outfits

**Verified current semantics:** `mutable_attributes.current_outfit` is the outfit the character wears
in this project whenever a shot gives no per-shot override (`prompt_compiler.py:508`,
`reference_prompts.py:187`, `frame_qc.py:147`); it is set from the MuseFlow `[CHAR] Trang phục` line
(`script_v2.py:604`). It is the project's active outfit, not the character's signature costume: in
Conan v3 Ran's is a pink hoodie, not her school uniform.

- `outfits[]` holds every approved or proposed outfit; `active_outfit_id` must name one of them
  (exactly one active outfit; validation error otherwise). `signature: true` marks a series' iconic
  costume and is independent of which outfit is active.
- Editing an outfit bumps its own `version`, not the character's visual version.
- `variations[]`: `{"when": <condition>, "change": "<visible change>"}`. Conditions are structured:
  `{"type": "weather", "equals": "<scene weather word>"}`,
  `{"type": "event", "subject": "<continuity subject>", "state": "<state>"}` (matches a
  `continuity_state` fact), `{"type": "action", "keyword": "<word in the shot action>"}`.

### 4.2 Signature props (design and ownership)

- `prop_code`: the Story Bible `prop` entry that defines the object (`prop_tranq_watch`); `null` when
  there is none, and then `description` is the definition (8.3). With a `prop_code`, `description` is a
  short visual summary and the prop entry stays the design record.
- `ownership`: `always_owned` (part of the look in every outfit) or `outfit` (only with `outfit_ids`).
- `default_anchor.body_part`: `face`, `head`, `neck`, `chest`, `wrist`, `hand`, `waist`, `back`,
  `pocket`, `none`; `side`: `left`, `right`, `center`, `none` (the character's sides).
- Ownership says what belongs to the character; where a prop is in a given shot, and whether it still
  exists, is story state (8.2–8.3).

## 5. Provenance and approval lifecycle

### 5.1 Coverage

- **Every non-empty content field has a provenance record**; a value without one is a validation
  error, so no value can enter the profile unsourced. Keys: dotted paths to leaves
  (`face.eyes.color`); a list of scalars is one path (`personality.core_traits`); list items with an id
  are keyed by id (`outfits.episode.lower`, `signature_props.watch` for the whole prop design,
  `physical.height_relations.char_ran_mori`); `performance.expressions.<id>` and `performance.movement`
  are one path each.
- **Exempt (structural):** `schema_version`, `versions`, `fingerprints`, ids, `version` counters,
  `active_outfit_id`, `signature_props[].prop_code` (a link to a Story Bible prop entry, which has its
  own record), `rules` and `references` (both carry their own `status`), `sources`, `provenance`.
- A `missing` record may exist for an empty field, to note why it is empty.

### 5.2 Records and sources

- A record is `{status, source_id, quote?, alternatives?, proposed_at, approved_at, note?}`. `quote` is
  the part of the source that supports this field. `source_id` names an entry of the profile's shared
  `sources` registry, so one operator statement or one wiki page is stored once.
- A source is `{type, …, stated_at, captured_at}`. `captured_at` (required) is when it entered
  MuseStudio. `stated_at` is when the statement was made, and is filled **only from a stored record**
  (a script revision time, a Studio edit time, a dated document); when no such record exists it is
  `null`. It is never copied from `captured_at`, estimated, or taken from someone's recollection.
  **No date is invented.**

| `type` | Fields | Meaning | Precedence |
|---|---|---|---|
| `operator` | `channel` (`studio`, `prompt`, `script_edit`), `quote`, `captured_from` | the operator typed or stated it; `prompt` = an instruction given in a prompt or chat, quoted verbatim | 1 |
| `canonical` | `asset_id` | extracted from the approved canonical image | 2 |
| `script` | `revision_id`, `line` | MuseFlow `[CHAR]` | 3 |
| `wiki` | `url`, `quote` | fan wiki or other public reference | 4 |
| `ai` | `model_id?`, `note` | a model guess with no other source | 5 |

- A lower-precedence source never overwrites a higher one; it is kept in `alternatives`. The project's
  own design wins over the wiki: the project manages its version of a character.

### 5.3 Status

| Status | Meaning | Used in prompts and checks |
|---|---|---|
| `missing` | no value | no |
| `proposed` | a value with a source, not confirmed in the Studio, whatever the source type (an operator statement in a prompt included) | **no** |
| `approved` | confirmed by the operator in the Studio | yes |
| `conflict` | an approved value that the sheet check found contradicted by the canonical image (9.5) | no, until resolved |

- Invariants (validation errors): `proposed`, `approved` and `conflict` require a value and a
  `source_id`; `missing` requires an empty value; a source must concern **this** character.
- **A version-2 profile reaches prompts and checks only through approved values.** Until the operator
  approves enough to pass readiness (13.1), the entry keeps compiling from its version-1 data (14.2).
- **Transitions:** every value starts `proposed`, except values the operator types in the Studio, which
  are `approved` with source type `operator`, channel `studio`; only the operator approves; the sheet
  check can move `approved` to `conflict`; resolving a conflict is an operator edit.
- **Audit:** `history[]` keeps the last 50 changes `{path, from, to, status, source_id, at}`; backups
  keep older ones.

## 6. Reference asset architecture

### 6.1 Request limits (exist)

| Request | Max reference images | Verified in |
|---|---|---|
| Still image (first frame, sheets) | 4 | `reference_prompts.py` `MAX_REFERENCE_IMAGES = 4`; `generation_queue.py` `_MAX_REFERENCE_IMAGES = 4` |
| Video | 3, besides the first frame | `muse2api_adapter.py` `MAX_VIDEO_REFERENCE_IMAGES = 3`; today the queue sends the shot's first-frame references minus the frame (`generation_queue.py:1657`) |
| First-frame check | 3, besides the checked frame | `frame_qc.py` `MAX_QC_REFERENCES = 3` |

### 6.2 Kinds

`reference.kind` enum:

| Kind | One per | Content | Depends on (7) |
|---|---|---|---|
| `canonical` | character | the approved design image, root of truth | its own image hash and revision |
| `face_sheet` | character | head front, three-quarter, profile; four expressions with the same identity | canonical + face/hair fields |
| `turnaround` | outfit | full body front, three-quarter, profile, back, on a height scale, neutral pose | canonical + visual fields + that outfit |
| `group` | recurring cast set | up to four members side by side at the same scale, full body, each in a named outfit | each member's turnaround fingerprint + member list |
| `prop_sheet` | signature prop | the prop alone, front and side | the prop's design fields |
| `legacy` | — | a version-1 reference not yet classified (14.3); exists only during migration | none (never outdated) |

Face-sheet panels are named by the anatomical side of the face they show (D46): `front`,
`left_three_quarter`, `right_three_quarter`, `left_profile` (the character's left cheek toward the
viewer), `right_profile`; which sides a sheet shows is decided with the sheet prompts (step 1C). A panel
is never mirrored to stand in for the other side.

`reference.status`: `candidate`, `approved`, `rejected`, `needs_revalidation`. A `legacy` item is
`approved` (it is what the project uses today) until it is reclassified or rejected.

```jsonc
{"asset_id": "ast_…", "kind": "turnaround", "outfit_id": "episode", "status": "approved",
 "fingerprint": "sha256:…", "members": null, "created_at": "…", "approved_at": "…"}
```

**No generated image is ever auto-approved.** Only references with status `approved` are sent to the
gateway; `candidate`, `rejected` and `needs_revalidation` never are.

### 6.3 Importance of a cast member in a shot

From shot data: subject of the action +3; speaks in the shot (dialogue speaker) +2; the face is in the
planned regions at medium close-up or tighter +2; holds or interacts with a key prop +1; first
in the composition +1; only at the edge or out of focus −2. Ties keep cast order. A score ≥ 3 makes
the character **critical** for the request.

### 6.4 Budget allocation by request type and shot intent

Every request records the asset ids it sent, the slot class and reason for each, and the coverage of
every cast member (6.6).

**Slot classes.** Each image sent belongs to exactly one class:

| Class | Source | Locks |
|---|---|---|
| `style` | the style entry's first image (exists) | drawing style |
| `operator_shot` | the shot's own `reference_asset_ids`, chosen by the operator (exists, `shots.reference_asset_ids`; sent first today, `reference_prompts.py:249`) | whatever the operator chose it for: a pose, a layout, a character |
| `character` | canonical, face sheet, turnaround or group sheet of a cast member | identity |
| `scene_master` | the first frame of the scene's (or location's) master shot | layout and set |
| `location` | the location sheet, only without a master | layout |
| `prop` | a prop sheet | a prop's design |

An `operator_shot` image may carry a role tag set by the operator: `pose`, `layout`, `character:<code>`
or `prop:<id>`; untagged images count as `pose`.

**Still image (cap 4).** Slots are filled in this order:

1. `style` (one fixed slot when the style entry has an image);
2. **all `operator_shot` images, in the operator's order; they are never dropped or cut** (budget rules
   below). A `layout` image takes the place of `scene_master`; a `character:<code>` image counts as that
   character's identity slot;
3. the remaining slots by the shot's intent:

| Intent | Order of the remaining slots |
|---|---|
| `environment_establishing` | scene master (else location sheet) → group sheet → critical characters by score |
| `character_group` | group sheet → critical characters by score → scene master |
| `action_wide` | the acting characters' turnarounds → scene master → key prop sheet |
| `dialogue` | face sheet or turnaround of the speaker(s) by score → scene master |
| `close_up` | face sheet of the character in frame → key prop sheet → scene master |
| `prop_insert` | prop sheet → scene master |

A character's sheet is the face sheet when the face is the main planned region, else the
active-outfit turnaround (with `camera_view` unknown, the turnaround, which shows every angle). A slot
whose class is already covered by an `operator_shot` image is skipped.

**Video (cap 3; the first frame is attached separately).** The frame carries style, set and layout.
Order: `operator_shot` images tagged `character:<code>` or `prop:<id>`, and untagged ones (today's
behaviour sends them all, `generation_queue.py:1657`); then identity slots by score, using the sheet
that matches the planned clip regions; `prop_insert` puts the prop sheet first. `pose` and `layout`
images are still-image only once tagged.

**Checks (cap 3, besides the checked frame).** Identity slots for the characters whose rules are being
judged, by score; the scene master only when set items are checked and at most one character is.
`operator_shot` images are not sent to checks: a check compares the frame with the approved references.

**Budget enforcement (never cut, never exceed).**

| Request | Fixed images | Result |
|---|---|---|
| Still image | `style` (0 or 1) + all `operator_shot` images | more than 4 → **`OPERATOR_REFERENCES_EXCEED_BUDGET`**, generation blocked before the gateway (a 422 on a single request; the shot skipped with this reason in a batch); exactly 4 → **`OPERATOR_REFERENCES_FILL_BUDGET`** warning, sent, every cast member without an identity image is `text_only` |
| Video | `operator_shot` images sent to video (tagged `character:`/`prop:` or untagged) | more than 3 → `OPERATOR_REFERENCES_EXCEED_BUDGET`, blocked before the gateway; exactly 3 → `OPERATOR_REFERENCES_FILL_BUDGET` warning |
| Check | none | automatic selection only |

- The operator resolves an excess by removing or retagging images (a `pose`/`layout` image does not go
  to video); MuseStudio never chooses which operator image to drop.
- Automatic references that do not fit are left out **by the documented priority** and recorded as
  `text_only` coverage with the reason `budget`; that is selection, not truncation.
- The request is assembled and counted before anything is sent; no request leaves with more images than
  the cap. **Verified today:** the code cuts silently at the cap in three places
  (`reference_prompts.py:89` and `:246`, `generation_queue.py:1666`); step 1C replaces those cuts with
  this check.

**Intent default** when the operator has not set one: `extreme_wide`/`wide` with no cast or with
three or more cast members → `environment_establishing`; `wide`/`medium_wide` whose action names a
movement → `action_wide`; three or more cast at `medium` or `medium_wide` → `character_group`; a shot
with dialogue at `medium`, `two_shot` or `over_the_shoulder` → `dialogue`; `medium_close_up`,
`close_up` → `close_up`; `extreme_close_up` whose composition names a prop → `prop_insert`. Anything
else → `dialogue` when there is dialogue, else `action_wide`. The resolved intent and its source
(operator or default) are recorded.

### 6.5 Canonical bootstrap (hybrid, per character)

The existing first reference of each character is assessed against this checklist:

| Condition | Needed for |
|---|---|
| face clearly visible, unobstructed | face identity (required) |
| hairstyle recognisable | required |
| the character alone, not merged with others | required |
| outfit fully visible | turnaround |
| body proportions visible (full body) | turnaround |
| no lighting that shifts colours | recommended |
| matches the project's target design (Conan: 14.5) | required |

- Meets all required items and the operator approves it → `canonical`.
- Face usable, body not → canonical for the face; a new turnaround is generated from it.
- Not usable (including "does not match the target design") → three candidate designs (3 images); the
  operator picks one, which becomes canonical.
- Visual fields are then extracted from the canonical image (`proposed`, source type `canonical`) and
  approved by the operator before any sheet is generated.
- A generated sheet is checked against the canonical image and approved fields, never used as evidence
  for features it introduced itself.

### 6.6 Coverage per character per request

Two separate records per cast member, never merged:

- **Reference coverage** (what the request sent): `full_reference` (own sheet or an `operator_shot`
  image tagged for them), `group_reference`, `text_only`.
- **Planned visibility** (what the shot plan says): `in_frame` or `out_of_frame` (the plan says the
  character is not in this shot or this sample).

What the image actually shows is a third, separate result of the check (9.2): `present`, `absent`,
`unclear`. A `text_only` character is never reported as matching a reference; its identity results
are capped at `uncertain` unless the frame clearly contradicts an approved value.

### 6.7 Reference modes and the derived list

- **Legacy mode** (version-1 entries, and version-2 entries until 14.3 completes): the entry's
  `reference_asset_ids` is authoritative and untouched; selection uses its first item, as today.
- **Typed mode:** `references[]` is authoritative; `reference_asset_ids` is derived on every write by
  the same service call (single writer) and contains **only `approved` references**, ordered: active
  turnaround, face sheet, canonical, other turnarounds, prop sheets. Group sheets are not in it (they
  belong to several characters and are selected per shot).
- A version-2 entry switches to typed mode only when every legacy item is classified (kind) or
  rejected; nothing derives `reference_asset_ids` from an empty or partial `references[]`.

### 6.8 Group sheets (demand-driven, derived)

- Generated only when the operator asks or the budget check reports that critical characters of a shot
  would go `text_only`; suggested for cast sets that recur in 3 or more shots, or when a height relation
  must be shown together.
- Only from members that each have an approved turnaround of the outfit used; never a source of
  identity facts.
- May replace individual sheets for members whose main planned region is not the face; never for a
  close-up member.
- Its fingerprint includes every member's turnaround fingerprint and the member list, so a change to one
  member's visual fields or used outfit marks exactly the group sheets that contain them.

## 7. Versioning and dependency rules

- `versions.profile` increments on any approved change; `versions.visual` when the visual fingerprint
  changes; `versions.canonical_revision` when the canonical image is replaced; each outfit and prop has
  its own `version`.
- **Canonical identity** = the asset's SHA-256 (`assets.sha256`, exists) plus `canonical_revision`.
- Fingerprints are SHA-256 of canonical JSON of **approved** values only (a proposal outdates nothing):

| Fingerprint | Inputs | Computed from |
|---|---|---|
| `fingerprints.visual` | `physical.*`, `face.*`, `hair.*`, always-owned props | step 1A |
| `fingerprints.outfits[id]` | that outfit's fields and version, its outfit props | step 1A |
| `face_sheet` | canonical identity, `face.*`, `hair` colour/style/bangs/strands/front/three-quarter/profile views, `skin_tone`, always-owned props on face or head | step 1C |
| `turnaround` | canonical identity, `fingerprints.visual`, `fingerprints.outfits[id]` | step 1C |
| `group` | each member's turnaround fingerprint, the ordered member list, each member's outfit id | step 1C |
| `prop_sheet` | the prop's `description`, `version` | step 1C |

- **Step 1A** stores `fingerprints.visual` and `fingerprints.outfits` on every approved change; no
  reference depends on them yet, so nothing is marked outdated. **Step 1C** stores a fingerprint on
  every typed reference and starts the comparison. `legacy` items carry no fingerprint and are never
  outdated.
- A typed reference whose stored fingerprint differs from the recomputed one becomes
  `needs_revalidation`. The operator re-approves it after the sheet check (9.5) or regenerates it.
  Replacing the canonical image does this to every face sheet, turnaround and group sheet of that
  character.
- Personality, performance, voice, rules, or another outfit changing touch no fingerprint.

## 8. Shot state and prompt compiler mapping

### 8.1 Shot state

`shots.shot_state` (JSON, new in step 1B):

```jsonc
{
  "intent": {"value": "dialogue", "source": "operator"},           // source: operator | default (6.4)
  "pov": null,                                                      // required when camera_angle = pov (8.1.1)
  "characters": {
    "char_conan_edogawa": {
      "outfit_id": "episode",
      "expression": "thinking",
      "camera_view": {"angle": "three_quarter", "visible_side": "character_left"},
      "head_turn": "forward",
      "clip_regions": ["face", "hair_front", "upper_body", "left_wrist", "left_hand"]   // optional override
    }
  },
  "props": {                                                        // keyed by prop instance (8.3)
    "prop_tranq_watch#1": {"state": "worn", "holder": "char_conan_edogawa",
                           "placement": {"body_part": "wrist", "side": "left"}},
    "prop_teacup#1": {"state": "in_hand", "holder": "char_conan_edogawa",
                      "placement": {"body_part": "hand", "side": "right"}}
  }
}
```

- **Regions:** `face`, `face_eyes`, `face_mouth`, `hair_front`, `hair_side`, `hair_back`, `upper_body`,
  `lower_body`, `left_wrist`, `right_wrist`, `left_hand`, `right_hand`, `feet`, `full_body`.
- **Every field is optional**, except `pov` on a `pov` shot. A shot with no `shot_state` still compiles
  and is checked, from the adapter and the defaults (14.4). The operator fills a field only to correct a
  default, so the cost of shot state grows with the exceptions, not with the number of shots.
- **Planned regions, not a hand-written timeline.** `clip_regions` is the set of regions the shot is
  planned to show at some time; when omitted it is derived from the shot size (8.4) plus the regions the
  action names (a watch, a hand, "turns around"). The **opening regions** are derived the same way from
  the opening state (`action_start`).
- **Time is derived, never stored.** When a check needs to know when a region should appear (sampling,
  timing notes), it reads the action's timed beats (`0–2s …; 2–4s …`) at check time. Every shot of
  Conan v3 has them (55 of 55, verified 2026-10-30). Beats are an expectation, not evidence that the
  model performed the action.
- **Checks decide from what the image shows** (9.2). Planned regions and beats only choose samples,
  pick prompt parts and add timing notes; they never make a visible region exempt.

#### 8.1.1 Point of view

```jsonc
"pov": {"character": "char_kogoro_mori", "visible_regions": ["left_hand", "right_hand"], "source": "operator"}
```

- When `shots.camera_angle = pov`, `shot_state.pov` is required; `character` is a cast or Story Bible
  character code, or `null` with `"kind": "unnamed"` for an unidentified watcher (the culprit's eyes).
  A `pov` shot without it gets the lint error `POV_SOURCE_MISSING`, which blocks its generation.
- The source is set by the operator only. **It is never inferred from `screen_direction`, `eyeline` or
  the action text.**
- The POV character is the camera: no `camera_view`, no face, no identity rules except on its
  `visible_regions` (its own hands holding a prop); other characters are drawn as seen from its eyes.

### 8.2 Scene entry state

`scenes.entry_state` (JSON, new in step 1B, same migration):

```jsonc
{"link": "continues_previous",            // story_start | continues_previous | new_sequence
 "props": {"prop_teacup#1": {"state": "in_hand", "holder": "char_ran_mori",
                             "placement": {"body_part": "hand", "side": "unknown"}}},
 "outfits": {"char_ran_mori": "episode"},
 "source": "operator"}                    // operator | default
```

| Link | Allowed for | Starting state |
|---|---|---|
| `story_start` | the first scene of a project (an episode is a project); required there | `entry_state` when given; otherwise each signature prop's first instance `worn` by its owner at the default anchor, active outfits, other props unknown |
| `continues_previous` | later scenes; the default | the end state of the previous scene, carried over |
| `new_sequence` | later scenes, set by the operator | `entry_state.props` and `outfits`; other instances as below |

- **Outfits (D47)** carry like story facts; only an explicit change changes them:

| Link or event | Outfit of each character |
|---|---|
| `story_start` | the outfit the first scene's `entry_state.outfits` declares; a character it does not declare starts in the project's active outfit (`active_outfit_id`, 4.1) |
| `continues_previous` | the outfit known at the end of the previous scene |
| `new_sequence` | still the outfit known at the end of the previous scene; only places and spatial state reset |
| an outfit change | only when declared: the scene's `entry_state.outfits`, or a shot's `shot_state.characters[code].outfit_id`, which holds in later shots and scenes until the next declared change |

  An inherited outfit never falls back to `active_outfit_id`; a character with no known outfit is
  `unknown`, never guessed. A legacy `outfit_overrides` text stays a per-shot override (14.4). Other
  shot-state fields are per shot and do not carry.
- **Story facts always carry, whatever the link:** a `destroyed` instance stays destroyed; a replacement
  instance (8.3) stays the current one. `new_sequence` resets positions, never existence.
- **Signature props on `new_sequence`:** the owner's current instance is placed at its default anchor
  only when its latest known state is not terminal and nothing in `entry_state` conflicts; otherwise its
  state is unknown. A signature prop never comes back by default after it was destroyed, handed over or
  stored.
- Other instances not listed on `new_sequence` are unknown. No instance returns to its owner
  automatically.
- Episodes are separate projects: facts across episodes (a watch destroyed in episode 1) are entered by
  the operator in the `story_start` entry state; a shared story state across projects is Phase 3.
- **Warnings:** an instance whose state crosses a scene boundary on a `default` link gets
  `PROP_STATE_ACROSS_SCENE_UNCONFIRMED` until the operator confirms the link or the entry state; an
  entry state or shot state that uses a destroyed instance is the lint error `PROP_DESTROYED`.

### 8.3 Props: definitions, instances, owners and holders

| Concept | What it is | Where |
|---|---|---|
| **Prop definition** | the design of a kind of object | a Story Bible `prop` entry (exists: 9 in Conan v3, e.g. `prop_tranq_watch`, `prop_teacup`), id = its `code_name`; a signature prop with no `prop` entry (Conan's glasses) gets the id `<character code>.<signature id>` (`char_conan_edogawa.glasses`) |
| **Prop instance** | one physical object | id `<definition id>#<n>`, unique in the project (`prop_tranq_watch#1`); created on first use: the `story_start` default for signature props, or the first shot or entry state that names it |
| **Owner** | whose object it is | on the instance: a character code or `null`; set at creation, inherited by a replacement unless stated |
| **Holder** | who has it now | derived from the latest state: `worn`, `carried`, `in_hand` → that character; `handed_to X` → X at the end of the shot; every other state → nobody |

A character's `signature_props[]` item links its definition with `prop_code` (4.2), so the Story Bible
prop entry stays the only design record.

**States** (per instance):

| State | Required fields | Meaning |
|---|---|---|
| `worn` | `holder`, `placement` | on the body (watch, glasses) |
| `carried` | `holder`, `placement` (`pocket`, `back`, `waist`) | with the character, not in hand |
| `in_hand` | `holder`, `placement.body_part = hand`, `side` (`left`, `right`, `unknown`) | held |
| `on_surface` | `surface` (set element text, prop instance id, or `unknown`) | put down |
| `handed_to` | `holder` (giver), `target_character` | given away during this shot |
| `stored` | `container` (text) | put away (bag, drawer) |
| `dropped` | `surface` (as `on_surface`; `unknown` allowed) | fell during this shot |
| `destroyed` | — | this instance is gone for the rest of the project |

- **Within a scene:** an instance keeps its last state in later shots until a shot changes it.
- **At the end of a shot:** `handed_to X` becomes `in_hand` of X (side `unknown` until stated): the
  **same instance** changes holder, its owner does not change. `dropped` becomes `on_surface` with the
  same `surface`; when that is `unknown`, the instance's place is unknown until a later shot states it,
  and a shot that plans to show it gets the lint `PROP_LOCATION_UNKNOWN`.
- **Across scenes:** per 8.2.
- **Terminal:** `destroyed` ends an instance; any later state for it is `PROP_DESTROYED`.
- **Replacement:** a new instance names the one it replaces, which must be `destroyed`:
  `"prop_tranq_watch#2": {"replaces": "prop_tranq_watch#1", "owner": "char_conan_edogawa", "state": "worn", …}`
  (a new watch from Agasa). Only an explicit replacement brings a kind of prop back to its owner; two
  instances that coexist simply have two ids and no `replaces`.
- **Rules about a signature prop** (9.1) apply to the owner's **current** instance (the newest one not
  destroyed) while the owner is its holder in a state that shows it; otherwise they are
  `not_applicable` (9.2).

### 8.4 What a prompt includes

**Camera view chooses the reference angle; the planned regions choose which DNA fields enter the
prompt. Which rules are judged depends on what the image shows (9.2).**

| Planned region | DNA parts used |
|---|---|
| `face` (any camera view, including `back` with `head_turn` over a shoulder) | `face.signature`, eye colour, and the face fields of the visible side; expression of the state |
| `face_eyes` / `face_mouth` | the matching face fields only |
| `hair_front` / `hair_side` / `hair_back` | `hair.views.front` / `profile` / `back`, plus colour and style |
| `upper_body` | shoulders, outfit upper and outerwear, props on chest or neck |
| `left_wrist`, `right_wrist`, `left_hand`, `right_hand` | props anchored there, with side; props `in_hand` in the same hand (`left_hand`: the character's own left hand) |
| `full_body` | `height_cm`, `head_to_body`, `height_relations` to other cast in frame, body type, posture, full outfit; `back_view` of the outfit when `camera_view.angle` is `back` |

**Face view.** The face angle is derived (never stored) from the body view and the head turn, and
chooses both the face-sheet panel named in the prompt ("match the profile panel of image 3") and the
face fields used:

The table takes the body's orientation to the camera (`camera_view`: angle and visible side) and the
head's turn relative to the body; the face view's side is the anatomical side of the face the camera
sees (D46).

| `camera_view.angle` | `visible_side` | `head_turn` | Face view | Side seen |
|---|---|---|---|---|
| `front` | — | `forward` | `front` | — |
| `front` | — | `toward_character_left` | `three_quarter` | `character_right` |
| `front` | — | `toward_character_right` | `three_quarter` | `character_left` |
| `three_quarter` | `character_left` | `forward` | `three_quarter` | `character_left` |
| `three_quarter` | `character_left` | `toward_character_left` (toward the camera) | `front` | — |
| `three_quarter` | `character_left` | `toward_character_right` (away from the camera) | `profile` | `character_left` |
| `three_quarter` | `character_right` | `forward` | `three_quarter` | `character_right` |
| `three_quarter` | `character_right` | `toward_character_right` (toward the camera) | `front` | — |
| `three_quarter` | `character_right` | `toward_character_left` (away from the camera) | `profile` | `character_right` |
| `profile` | `character_left` | `forward` | `profile` | `character_left` |
| `profile` | `character_left` | `toward_character_left` (toward the camera) | `three_quarter` | `character_left` |
| `profile` | `character_left` | `toward_character_right` (away) | none (no face) | — |
| `profile` | `character_right` | `forward` | `profile` | `character_right` |
| `profile` | `character_right` | `toward_character_right` (toward the camera) | `three_quarter` | `character_right` |
| `profile` | `character_right` | `toward_character_left` (away) | none (no face) | — |
| `back` | — | `forward`, `toward_character_left`, `toward_character_right` | none (no face) | — |
| `back` | — | `over_shoulder_left` | `profile` | `character_left` |
| `back` | — | `over_shoulder_right` | `profile` | `character_right` |
| `front`, `three_quarter`, `profile` | any | `over_shoulder_left`, `over_shoulder_right` | `unknown` | — |
| `unknown`, or any with `head_turn` `unknown` | any | any | `unknown` | — |

- Face view none → no face fields in the prompt; face rules are `not_visible` unless the image shows the
  face. A face region planned with face view none is a validation error.
- Face view `unknown` → no face-angle sentence and no panel named; a face sheet, when sent, is sent
  whole (all three panels) so the model is not pushed toward the front panel.
- **Camera view `unknown`:** the prompt gives no view instruction (it neither says "front" nor "back"),
  the turnaround is the reference, and the regions come from `clip_regions` or the derived defaults. The lint
  `CHARACTER_VIEW_UNSPECIFIED` warns when the shot needs a specific view: a close-up size; a legacy
  `screen_direction` part that says `away` or `back to camera`; composition or action text containing
  `behind`, `from behind`, `back to`, `over the shoulder`, `profile`, `quay lưng`, `từ phía sau`.
- **Shot-size defaults** for derived regions: `extreme_wide`/`wide` → `full_body`;
  `medium_wide`/`medium`/`two_shot`/`over_the_shoulder` → `upper_body`, `face`, `hair_front`;
  `medium_close_up`/`close_up` → `face`, `hair_front`, `upper_body`; `extreme_close_up` → the region
  named in the composition, else `face`.
- **Consistency of camera words:** the compiler writes one view sentence per character from
  `camera_view` and `head_turn` (for example "seen from behind, head turned over his left shoulder"),
  and nothing else in the character block may state a view; planned regions never contradict the face
  view (a `face` region with face view none is a validation error).

### 8.5 Three prompts, three mappings

| Prompt | Character content |
|---|---|
| **First-frame image** | name, view sentence, parts for the opening regions, active outfit, props with state and side, `Keep:`/`Avoid:` from applicable rules, expression of the state; no personality |
| **Full shot** (text-to-video, no frame) | the first-frame content for the clip regions, plus `performance.movement` and `acting` |
| **Image-to-video** | per visible character: an **identity lock** (face signature, hair colour and silhouette, eye colour, head ratio), an **appearance lock** (active outfit's key items, signature props with side), a **state lock** (props in hand, applicable continuity facts), then the shot's **action** and a **continuity line**: keep each face, costume and prop; do not mirror the frame; no character or action beyond the shot's cast and action |

- Lock lengths come from a per-model `prompt_budgets` setting (words per character block, total words),
  not from constants in code.
- Personality never enters an image prompt; it shapes `performance`, which only video prompts use.
- Expression comes from the state through `performance.expressions[<id>]`; identity rules are written
  so that an expression cannot break them.
- **D7:** the locks ship behind a setting; the 4-shot A/B run (13.4) is preliminary and cannot turn them
  on by default; an extended run covering front, three-quarter, back, head turn, running and prop
  interaction decides.

## 9. Continuity and QC architecture

### 9.1 Rules

```jsonc
{"rule_id": "CONAN_WATCH_LEFT", "category": "signature_prop",  // identity | hair | proportion | outfit | signature_prop
 "severity": "critical",                                         // critical | major | minor
 "source_paths": ["signature_props.watch.default_anchor"],
 "applies_when": {"outfit_ids": null, "conditions": []},         // structured conditions (4.1)
 "visible_when": ["left_wrist", "right_wrist"],                  // judged only where one of these is visible
 "expected": {"type": "prop_at", "prop_id": "watch", "body_part": "wrist", "side": "left"},
 "forbidden": [{"type": "prop_at", "prop_id": "watch", "body_part": "wrist", "side": "right"},
               {"type": "prop_absent", "prop_id": "watch", "region": "left_wrist"}],
 "prompt_keep": "", "prompt_avoid": "",                          // derived from the predicates when empty
 "qc_method": "vision",                                          // vision | ratio_measure | none
 "status": "approved"}
```

Predicate types: `attribute_equals {path}`, `prop_at {prop_id, body_part, side}` (`prop_id` is the
character's signature prop id; it resolves to the owner's current instance, 8.3),
`prop_absent {prop_id, region}`, `proportion {relative_to, ratio, tolerance}` (only `ratio_measure`,
full-body shots, Phase 2). The rule's prop expectation is overridden by the shot state when the state
moves the prop (a watch `stored` in a pocket makes `CONAN_WATCH_LEFT` `not_applicable` for that shot).

| Consumer | Use of the same rule |
|---|---|
| Prompt compiler | `Keep:`/`Avoid:` lines, only for rules whose `visible_when` regions are planned |
| Pre-generation lint | shot state contradicts a rule (unknown outfit id, prop state breaking `expected` without a state change) |
| First-frame check | one item per applicable rule; judged where the image shows its region |
| Intra-clip check | the same items on each sample; beats only add timing notes |
| Pairwise / sequence check | rule results compared across shots (Phase 2) |

**Coverage requirement (readiness):** every critical identity path (`face.signature`,
`face.eyes.color`, `hair.color`, `hair.style`, `physical.head_to_body`) and every signature prop has at
least one approved rule.

### 9.2 Field status vs QC status

Field status (5) describes data. **QC status** describes one rule on one image:

| Status | When |
|---|---|
| `not_applicable` | the rule's conditions or outfit do not apply, or the story state takes the prop away (stored, handed over, destroyed instance) |
| `not_visible` | the image does not show the rule's region (out of frame, hidden, turned away) |
| `uncertain` | the region is visible but too small, blurred or lit to judge |
| `pass` | visible, clear, matches |
| `fail` | visible, clear, contradicts the approved value |

**The status depends on what the image shows, never on what was planned.** A rule whose region is
visible is judged, whether or not the plan or the beats expected it at that moment. Planning only adds a
separate **timing note**: a region the beats expect at that moment but the image does not show gets
`not_visible` plus "the action may not have happened yet"; it is never an identity failure.

**Who is in the frame is also judged from the image.** Each check asks the model to list every person
it sees, matched to the cast and to the other Story Bible characters it recognises:

| Observed | Result |
|---|---|
| a cast member present, absent or unclear | per character `present` / `absent` / `unclear`; an absent cast member planned `in_frame` is a major issue |
| a Story Bible character not in the shot's cast | `UNEXPECTED_CHARACTER_PRESENT` (major), and that character's identity rules are judged too, because what is shown is evidence |
| an unrecognised extra person | `UNEXPECTED_PERSON_PRESENT` (major) unless the composition allows extras (crowd, passers-by) |

Today the check lists an extra character only as a free-text major issue (`frame_qc.py`); 1D makes it
a typed result.

### 9.3 Evidence

Each rule result stores `{rule_id, status, seen, regions_seen, timing_note, frame_asset_id,
timestamp_s, model_id, references_sent, coverage}`. The model must describe what it sees in the region
(`seen`); a `fail` without `seen` becomes `uncertain`. A single model answer is **advisory**: it sends
the frame to review, it never rejects or regenerates on its own. A rule category counts as reliable only
after its measured accuracy meets the stage targets of 13.4; until then its fails are labelled
"unconfirmed".

### 9.4 Severity and verdict

| Result | Effect |
|---|---|
| `fail` on critical or major | frame `review` |
| `fail` on minor | warning shown on the frame, verdict unchanged |
| `uncertain` on critical | frame `review`, listed apart as "needs a look" |
| `uncertain` on major or minor, `not_visible`, `not_applicable` | recorded, no effect |

### 9.5 Sheet check

After a sheet is generated: compare it with the canonical image and the approved visual fields; list
disagreements by field path. The operator approves, rejects or edits; a disagreement on an approved
field sets it to `conflict` until resolved.

### 9.6 Four check levels

| Level | Compares | Phase |
|---|---|---|
| **First-frame** | the first frame with approved DNA rules, the set and the composition | exists as version 2 (`frame_qc.py`); identity group added in 1D |
| **Intra-clip** | sampled frames of one take with approved DNA rules, judged on what each sample shows; never frame-to-frame pixel identity | **1D pilot** |
| **Pairwise** | the last frame of take N with the first frame of shot N+1, per shot state and rule | 2 |
| **Sequence** | rule results along a scene or episode (outfit changes, props that vanish) | 2 |

**Intra-clip sampling (deterministic).** Candidates, in priority order; the first `cap` (default 6)
are checked, ties broken by time:

1. frame 0 and the last frame (both extracted per take today by
   `muse_media.boundary_frames.extract_boundary_frames`);
2. the middle frame;
3. the midpoint of each beat that names a key prop or a signature prop;
4. the midpoint of each beat that names a turn or a pose change (`turns`, `raises`, `kneels`, `sits`,
   `stands`, `falls`, `quay`, `giơ`, `quỳ`, `ngồi`, `đứng`, `ngã`);
5. the midpoint of each beat that names a character entering or leaving, or a hand-off;
6. the midpoints of the remaining beats.

When candidates are left over, the result is marked `coverage: partial` and lists the beats not
sampled; a partial check never reports the clip as fully checked. A rule that passes on one sample and
fails on a later one where its region is visible and clear is **drift**; a rule that becomes
`not_visible` or `not_applicable` (turned away, hidden, condition triggered, prop moved by the shot
state) is a legitimate change.

### 9.7 Existing check (exists)

The first-frame check version 2 (checklist from composition, opening state, continuity facts, the
previous shot's end and the set; size and angle compared in code; major/minor issues) stays; the rules
add a checklist group `identity` with the five statuses. The per-character `present`,
`matches_reference`, `screen_side` and `facing` answers stay.

## 10. Studio UX requirements

- Profile editor: sections Identity, Body, Face, Hair, Outfits, Props, Rules, References, Performance;
  each field shows status, source (with quote and channel) and alternatives; approve, reject and edit in
  one click; field history visible.
- Readiness meter listing unmet items of 13.1.
- References: per kind, candidates side by side, approve or reject, "needs revalidation" badge naming
  the dependency that changed, image cost shown before generating; the bootstrap checklist (6.5); the
  classification of legacy items.
- Shot inspector: the resolved intent and, per character, the resolved state with its source (explicit,
  adapter or default), the planned regions, coverage and references sent, rule results per check
  level with `seen`, seen regions, timing notes and timestamps.
- Scene panel: entry link and entry state, with the cross-scene prop warnings.

## 11. Implementation plan and dependencies

| Step | Scope | Depends on | Image cost |
|---|---|---|---|
| **1A** | `CharacterDnaV2`, validation, provenance with a shared source registry, source types and precedence (5), `fingerprints.visual`/`outfits`; per-character upgrade from version 1 in **legacy reference mode**; derived `immutable_traits`; byte-identical version-1 prompts | — | 0 |
| **QC reliability pilot** | hand-written rules (9.1 shape) for Conan, Yuka, Kenji and Ran on the existing frames; a prototype rule prompt with the five statuses; the labelled set and stage-1 report of 13.4. Its result decides the rule wording, the evidence fields and whether a category may be judged by the model at all, before 1C and 1D are built | 1A | chat only, plus human labelling |
| **1B** | one migration: `shots.shot_state` and `scenes.entry_state` (plain ADD COLUMN); read-only legacy adapter (14.4); orientation fields (2.1); planned regions derived from size and action; intent defaults; prop instances, state machine, `story_start` and cross-scene propagation (8.2–8.3); face-view table (8.4); operator reference tags; the three prompt mappings (8.4–8.5); prompt budgets; locks behind a setting | 1A | 0 |
| **1C** | typed references, classification of legacy items, asset-id remapping in duplication and restore (14.3), reference fingerprints, budget allocation by intent and coverage (6.3–6.6), budget enforcement replacing today's silent cuts (6.4), bootstrap (6.5), sheet prompts and sheet check, group sheets on demand | 1A, 1B | Conan pilot: 0–3 candidates + 1 face sheet + 1 turnaround |
| **1D** | rules with predicates, `identity` group with five statuses, seen regions, timing notes and evidence, observed presence and unexpected characters (9.2), deterministic sampling (9.6), severity, lint, readiness gate as a warning, **intra-clip pilot** | 1B, 1C, QC reliability pilot | chat only (+ frame extraction) |
| **1E** | Studio editor, reference manager, shot inspector, scene panel | 1A–1D | 0 |
| Pilot | Conan → Yuka → Kenji → Ran through 1C–1D and the evaluation of 13.4; the rest of the cast only after all four pass | 1A–1E | per character as 1C |
| 2 | pairwise and sequence checks, proportion ratios, expression and movement profiles in prompts, `[CHAR]` keys for the new fields | Phase 1 | per sheet |
| 3 | shared character library across projects, version tables | Phase 2 | 0 |

Batch first-frame generation of Conan v3 stays paused until the pilot passes.

## 12. Decision records

| # | Decision | Status |
|---|---|---|
| D1 | Profile as validated JSON in `story_bible_entries.mutable_attributes.dna`; tables in Phase 3 | kept |
| D2 | Characters per project, inherited by new episodes | kept |
| D3 | One face sheet per character, one turnaround per outfit, a canonical image as root | draft 2, extended in 3 |
| D4 | Prompt parts chosen by planned regions and camera view; shot size only as default | draft 2, refined by D25 |
| D5 | Readiness gate: warning in Phase 1, blocker for batches after it | kept |
| D6 | Shot state in Phase 1, with a read-only legacy adapter | draft 2; now `shots.shot_state` |
| D7 | Identity/appearance/state locks in the video prompt behind a setting until an extended A/B run | draft 2, tightened in 3.1 |
| D8 | Five QC statuses per rule; fail only on visible, clear evidence | draft 2 |
| D9 | Reference dependencies by fingerprint over approved values | draft 2 |
| D10 | A canonical design before any sheet; no generated image is auto-approved | draft 2 |
| D11 | Canonical image hash and revision are inputs of every derived sheet's fingerprint | draft 3 |
| D12 | Intra-clip check in Phase 1D as a pilot; the clip-wide goal is not claimed before it | draft 3 |
| D13 | Separate budget policies for still images, video and checks | draft 3, still order replaced by D27 |
| D14 | One meaning per orientation field; `camera_view` never inferred from `screen_direction` | draft 3 |
| D15 | Prop state machine with propagation within a scene | draft 3, extended by D26 |
| D16 | Legacy and typed reference modes; profile asset ids remapped on duplication and restore | draft 3 |
| D17 | Source precedence: operator > canonical > script > wiki > AI; lower sources become alternatives | draft 3, source types in 3.1 |
| D18 | `current_outfit` is the project's active outfit (verified), mapped to `active_outfit_id` | draft 3 |
| D19 | Hybrid canonical bootstrap per character | draft 3 |
| D20 | Group sheets only on demand, derived, invalidated per member | draft 3 |
| D21 | Model check answers are advisory until their accuracy is measured per rule category | draft 3 |
| D22 | Prompt lengths from per-model budgets; no unconditional "nobody enters" | draft 3 |
| D23 | Checks judge observed visibility; planned regions (`clip_regions`) are derived and optional; timing comes from the action beats at check time, never a hand-written timeline | **3.1**, revised in 3.2 |
| D24 | The legacy adapter maps only what the old text proves (verb classes, 14.4); everything else `unknown` | **3.1** |
| D25 | Face fields follow planned regions and face rules follow what the image shows, not the body angle; an unknown view is never treated as front | **3.1** |
| D26 | Prop and outfit state crosses scenes by default (`continues_previous`), reset only by an explicit `new_sequence` entry state | **3.1** |
| D27 | Still-image reference order chosen by shot intent (6.4) | **3.1** |
| D28 | Conan's project target design is the operator's stated design (14.5); the wiki design is an alternative; the canonical image needs separate approval | **3.1** |
| D29 | Human ground truth for check accuracy; stage targets for false positives and negatives (13.4) | **3.1** |
| D30 | The derived `reference_asset_ids` holds only approved references; candidates, rejected and outdated never reach the gateway | **3.1** |
| D31 | Character fingerprints from 1A, reference fingerprints and outdating from 1C | **3.1** |
| D32 | The QC reliability pilot runs right after 1A, before the reference system (1C) and the identity checks (1D) are built | **3.2** |
| D33 | Freeze gate: every row of 14.1 is re-verified against the code and the project data on the day of the freeze | **3.2** |
| D34 | Every non-empty content field has a provenance record pointing at a shared source; only approved values reach prompts and checks | **3.3** |
| D35 | Statuses `missing`, `proposed`, `approved`, `conflict`; an operator statement made outside the Studio is `proposed` until confirmed; no source date is invented (`stated_at`, `captured_at`) | **3.3** |
| D36 | Prop instances: `destroyed` is terminal per instance, story facts carry across every scene link, only an explicit replacement brings a prop back; the first scene of a project is `story_start` | **3.3** |
| D37 | `camera_angle` defined as a viewpoint field with height, roll and point-of-view values, kept as one field | **3.3** |
| D38 | Face view derived from body view and head turn by a fixed table; unknown stays unknown | **3.3** |
| D39 | Operator shot references are a slot class of their own, sent first after the style image, never dropped; optional role tags | **3.3** |
| D40 | Reference coverage, planned visibility and observed presence are three separate records; characters outside the cast are judged from the image | **3.3** |
| D41 | Deterministic intra-clip sampling by priority; partial coverage is reported, never a full pass | **3.3** |
| D42 | Operator references over the cap block generation before the gateway (`OPERATOR_REFERENCES_EXCEED_BUDGET`); at the cap they are sent with `OPERATOR_REFERENCES_FILL_BUDGET`; nothing is cut or sent over the cap | **3.4** |
| D43 | Prop definition (Story Bible `prop` entry or inline signature prop), project-unique instances `<definition>#<n>`, owner on the instance, holder derived from state; prop states keyed by instance at shot level | **3.4** |
| D44 | `shot_state.pov` names the viewpoint of a `pov` shot, set only by the operator; missing it blocks generation | **3.4** |
| D45 | `stated_at` only from a stored record, else `null`; `captured_at` required | **3.4** |
| D46 | A face view's side is the anatomical side of the face the camera sees; `head_turn` is relative to the body; face-sheet panels are named by anatomical side and never mirrored | **3.5** |
| D47 | Outfits are inherited through every scene link and change only by a declared change; no fallback to the active outfit once one is inherited; unknown stays unknown | **3.5** |

Changes in 3.5 (operator decisions after step 1B, 2026-10-30): the face-view table states every side as
`character_left`/`character_right` (the wording "that side" is removed); face-sheet panel names; outfit
inheritance across scene links (8.2); the muse.ai view-following experiment (14.6). No new migration.

Changes in 3.4 (final pre-freeze request, 2026-10-30): budget enforcement without cutting; prop definitions, instances, owners and holders, with prop states keyed by instance; `pov` source; wording of proposed vs missing fields; the `stated_at` rule. No new migration: `shot_state` and `entry_state` already come in the single step-1B migration.

Changes in 3.3 (review of draft 3.2, 2026-10-30): provenance for every content field through a shared source registry, statuses renamed (`proposed`), source dates not invented; prop instances, terminal states that survive scene links and `story_start`; `camera_angle` semantics; face view table; operator shot references as a slot class; coverage, planned visibility and observed presence split; unexpected characters; deterministic sampling.

Changes in 3.2 (muse.ai review of 2026-10-30): no hand-written visibility timeline; checks judge observed visibility (this removes a contradiction in 3.1, where 9.2 both exempted unplanned regions and judged them); every shot-state field optional; the QC reliability pilot moved before 1C; 14.1 re-verified.

Changes from draft 3 (review of 2026-10-30): visibility timeline (replaced in 3.2); legacy adapter limited to proven
mappings; face handling by regions and unknown views; cross-scene state with scene entry state; intent-
based still-image allocation; a valid example (an active outfit that exists); the `legacy` reference
kind and the approved-only derived list; operator prompt statements as a source type; fingerprint timing;
Conan's project design; labelling roles and stage thresholds; the A/B run marked preliminary.

## 13. Acceptance criteria and test matrix

### 13.1 Readiness of a character

Approved: canonical name, both ages, role, `head_to_body`, body type, at least one height relation,
`face.signature`, eye shape and colour, hair colour and style, `hair.views.front` and `back`, an active
outfit; rules covering the critical paths of 9.1 and every signature prop; an approved canonical image,
face sheet and active-outfit turnaround, none `needs_revalidation`; no field in `conflict`.

### 13.2 Automated tests

| Group | Condition |
|---|---|
| Schema | the example of 3.1 validates; types, enums, required fields, exactly one active outfit that exists, provenance invariants, source types and precedence, alternatives kept |
| Provenance | every non-empty content field of the 3.1 example has a record; a value without one is rejected; every `source_id` resolves; `proposed` values never reach a prompt or a check; `stated_at` may be `null`, `captured_at` may not |
| Compatibility | version-1 entries: byte-identical prompts and hashes for every existing prompt test |
| Migration | upgrade keeps `reference_asset_ids` order and `current_outfit` meaning; legacy mode never empties references; typed mode refused while a legacy item is unclassified; duplication and restore of version-1 and version-2 entries remap asset ids inside the profile |
| Derived list | only `approved` references; candidate, rejected, needs-revalidation and group sheets excluded; order as 6.7 |
| Fingerprints | in 1A nothing is outdated; personality or voice change outdates nothing; hair change outdates the face sheet, turnarounds and group sheets with that member; one outfit change outdates only its turnaround and the group sheets using it; replacing the canonical image marks all derived sheets `needs_revalidation`; a proposal outdates nothing |
| Compilation | every combination of planned region × camera view (including `unknown`) × head turn × shot size in 8.4; one view sentence per character; personality absent from image prompts |
| Selection | caps per request type never exceeded; `operator_shot` images first after `style`, never dropped or cut; style + operator images over 4 (still) or operator images over 3 (video) → `OPERATOR_REFERENCES_EXCEED_BUDGET` and nothing sent; exactly at the cap → `OPERATOR_REFERENCES_FILL_BUDGET` and sent; automatic references left out only by priority, recorded with reason `budget`; role tags respected; order by intent (6.4); intent defaults; group substitution only under 6.8; asset ids, reasons and coverage recorded |
| Shot state | a shot with no `shot_state` compiles and is checked; derived planned and opening regions; `face` with `back` and `forward` rejected; legacy adapter mapping of 14.4 |
| Prop states | transitions and propagation of 8.3 within and across scenes; `destroyed` then used is a lint error; hand-off gives the target an `in_hand` state; nothing returns to its owner by default |
| Outfit inheritance | `story_start` takes the declared outfit, else the active one; `continues_previous` and `new_sequence` both keep the outfit known at the end of the previous scene; a declared change (entry state or a shot's `outfit_id`) holds in later shots and scenes; no fallback to `active_outfit_id` once an outfit is inherited; no known outfit stays `unknown` |
| Prop lifecycle | instance ids unique per project; a hand-off changes the holder of the same instance, not its owner; a destroyed instance stays destroyed through `continues_previous` and `new_sequence`; a replacement must name a destroyed instance and creates the next one; `dropped` with `surface: unknown` leaves the place unknown and a later planned showing warns `PROP_LOCATION_UNKNOWN`; the first scene of a project must be `story_start`; signature props are not re-anchored when their last state is terminal |
| Face view | every row of the face-view table of 8.4, including `unknown` and face view none with a planned `face` region (rejected) |
| Sampling | candidate order of 9.6 with ties by time; more candidates than the cap gives `coverage: partial` and the list of beats not sampled |
| Presence | a non-cast Story Bible character seen → `UNEXPECTED_CHARACTER_PRESENT` and its rules judged; an unrecognised person → `UNEXPECTED_PERSON_PRESENT` unless extras are allowed |
| QC statuses | region not shown → `not_visible` (plus a timing note when a beat expected it); a region shown but not planned is judged; `not_applicable` only from conditions, outfit or shot state; fail without `seen` → `uncertain`; `text_only` never "matches reference"; severity table of 9.4 |

### 13.3 Scenario tests

| Case | Expected |
|---|---|
| Conan front close-up | face sheet chosen, face fields and face rules used |
| Conan from behind, no head turn | back hair view, no face fields; face rules `not_visible` (the face is not shown) |
| Conan from behind, head turned over his left shoulder | back hair view plus face fields of the visible side; face rules judged where the face is clear |
| Conan three-quarter | face kept, not treated as front or back |
| Conan's view not declared in a close-up | no view sentence, turnaround reference, `CHARACTER_VIEW_UNSPECIFIED` |
| Conan raises his watch in the 2–4 s beat | 0 s and 5 s samples: wrist rule `not_visible` (wrist not shown); judged on the sample where the wrist shows |
| Model shows the watch late (at 5 s) | 2–4 s sample: `not_visible` with a timing note; 5 s: judged because seen |
| Watch visible at 0 s although no beat raises it | judged at 0 s (what is shown is evidence) |
| Watch on the right wrist | `fail` on `CONAN_WATCH_LEFT` |
| Watch `stored` in a pocket by the shot state | the rule `not_applicable`; no fail when it is absent |
| Conan beside Ran, full body | height relation in the prompt |
| Approved outfit change by state | pass |
| Unplanned outfit change | `fail` on the outfit rule |
| Extreme close-up of the eyes | body rules `not_visible` (the body is not shown); no fail |
| Partly hidden character | `not_visible` or `uncertain`, no fail |
| Teacup handed from Kenji to Ran, next scene continues | `prop_teacup#1` is held by Ran at the start of the next scene (same instance, owner unchanged); Kenji holds nothing |
| Next scene marked `new_sequence` without the teacup | teacup unknown; no carry-over |
| Library establishing shot with four characters | style, scene master, group sheet (if any), then critical characters |
| Close-up of Conan with style and master available | style, Conan's face sheet, then prop sheet or master |
| Reverse angle | no continuity failure from the cut alone |
| Crossing the axis with a stated move | no flip warning (exists, `SCREEN_DIRECTION_FLIP` exemptions) |
| Face sheet regenerated | only references depending on it become `needs_revalidation` |
| Restore a backup with version-2 entries | profile asset ids remapped, sheets resolvable |
| Legacy `CONAN: screen-right, looks screen-left` | position `screen_right`, eyeline `screen_left`, movement `unknown`, view `unknown` |
| Ran changes into her school uniform in scene 2 (shot `outfit_id`), scene 3 is `new_sequence` | scene 3 starts with Ran in the uniform, not her active outfit |
| Conan's watch destroyed in scene 3, scene 4 is `new_sequence` | no watch in scene 4; `CONAN_WATCH_LEFT` `not_applicable`; an entry state that puts it back is `PROP_DESTROYED` |
| Agasa gives Conan a new watch | `prop_tranq_watch#2` with `replaces: prop_tranq_watch#1` (destroyed); the watch rule applies to #2 |
| Replacement of a watch that is not destroyed | rejected; two coexisting watches need two ids without `replaces` |
| Style image + 4 operator images on a still | `OPERATOR_REFERENCES_EXCEED_BUDGET`; nothing reaches the gateway |
| Style image + 3 operator images on a still | `OPERATOR_REFERENCES_FILL_BUDGET`; sent; cast without identity images `text_only` |
| 4 untagged operator images on a video | `OPERATOR_REFERENCES_EXCEED_BUDGET`; retagging two as `pose` brings it to 2 and lets it run |
| `pov` shot without `shot_state.pov` | `POV_SOURCE_MISSING`; generation blocked |
| Kogoro's point of view, his hand holding the teacup | Kogoro has no face or `camera_view`; his hand and the teacup are judged |
| Bolt dropped, surface unknown, shown two shots later | `PROP_LOCATION_UNKNOWN` warning on the later shot |
| First scene of the project | link `story_start`; signature props at their default anchor |
| Conan seen from behind, looking over his left shoulder | face view `profile` (`character_left`); that face-sheet panel named in the prompt |
| Operator attaches a pose image to a close-up | sent right after the style image; the face sheet takes the next slot |
| Ran appears in a shot where she is not cast | `UNEXPECTED_CHARACTER_PRESENT`; Ran's identity rules judged on what is shown |
| A 6 s clip with 9 beats and a cap of 6 | first, last, middle, prop and pose beats sampled; result `coverage: partial` listing the rest |

### 13.4 Evaluation (evidence in `docs/evidence/muse2api/`)

1. **Ground truth by people.** The operator, or a person they name who knows the designs and the script,
   labels each sample per rule: `pass`, `fail`, `not_visible`, `uncertain`. A model may pre-label; a
   person confirms every label. The model being evaluated is never the ground truth. A second person
   labels 20–30% of the set independently; the operator settles disagreements.
2. **Stratified samples:** per character, per rule category, per visibility state (clear, partly hidden,
   out of frame) and per view (front, three-quarter, back, head turn).
3. **Report** false positives and false negatives separately per category and severity, with the sample
   count and a 95% confidence interval; a category with too few samples is reported as such, not as a
   rate.

| Stage | False positives | False negatives |
|---|---|---|
| Pilot (30 Conan v3 frames) | measured; a diagnostic, not a gate | analysed per severity |
| Extended pilot (four characters) | target ≤ 10% per category with enough samples | no observed critical false negative |
| Production rollout | target ≤ 5% | target < 1–2% for critical rules, once samples allow |

These are targets for the system, not claims about any model. A zero on 30 frames proves nothing about
99% accuracy.

4. **Generation before/after** for each pilot character, manually reviewed.
5. **Video locks (D7).** The 4 shots × 2 prompts run is preliminary. Before the locks become a default,
   an extended run covers front, three-quarter, back, head turn, running and prop interaction, with
   intra-clip samples scored by a person.
6. **No loosening to improve pass rates.** Any threshold or prompt change records its effect on the
   labelled set before it is adopted.

## 14. Migration and backward compatibility

### 14.1 Verified current behaviour

Re-verified row by row against the code and the Conan v3 data on 2026-10-30 (freeze gate D33).

| Fact | Where |
|---|---|
| DNA version 1 is `mutable_attributes.dna` with seven keys (`face`, `eyes`, `hair`, `build`, `apparent_age`, `expression`, `signature_detail`) | `script_v2.py` `CHAR_DNA_FIELDS`; `script-studio/state.ts` `CHARACTER_DNA_FIELDS` |
| `immutable_traits` is an optional free appearance text followed by the DNA as `label: value; …`, then `; acting: …`; prompts read it | `script_v2.py:598–602`; `script-studio/state.ts` (compose, `ACTING_PREFIX`); `prompt_compiler.py:510` |
| `current_outfit` is the project's active outfit, overridden per shot by `shots.outfit_overrides` | `prompt_compiler.py:508`; `reference_prompts.py:187`; `frame_qc.py:147`; set from `[CHAR] Trang phục` |
| New reference images are appended to `reference_asset_ids` (max 32); prompts use the first one | `reference_image_service.py:636`, `:48`; `reference_prompts.py` `shot_reference_asset_ids` |
| Project duplication and backup restore remap only the `reference_asset_ids` column, not asset ids inside `mutable_attributes` | `project_duplication.py:163–169`; `backup_service.py:1339–1340` |
| `screen_direction` is free text `subject: side, verb direction; …`, carried within a scene. Its parser returns one "facing" value from **either** a look verb (looks, faces, gazes, turns, nhìn, hướng về, quay sang) **or** a movement verb (walks, moves, runs, steps, crosses, heads, đi, chạy, bước), with values `left`, `right`, `camera`, `away` | `services/screen_direction.py` `_TURN`, `_FACING_RE`, `parse_direction` |
| `continuity_state` is free text `subject: state; …`, carried within a scene only | `services/continuity_state.py` |
| Every video take gets its first and last frames extracted and stored on the take (Conan v3: 5 of 5 takes) | `generation_queue.py:2411–2413` → `_extract_video_boundary_frames` (`:320`) → `muse_media/boundary_frames.py`; `shot_takes.first_frame_asset_id`/`last_frame_asset_id` |
| Every Conan v3 shot action has timed beats (`0–5s …`) | project data, 55 of 55 shots |
| Each Conan v3 character has one reference (2026-10-29 13:11–13:44); Conan's shows dark brown hair, a royal-blue blazer and blue-grey shorts, i.e. the wiki design, not the target of 14.5 | project data, Story Bible and asset `ast_da0a097110` |

### 14.2 Upgrade of a character (step 1A)

1. Dry run first: an endpoint shows the version-2 profile that would be written, field by field.
2. On confirmation: the seven fields map to profile fields (`face` → `face.signature`, `eyes` →
   `face.eyes`, `hair` → `hair.style`, `build` → `physical.body_type` and relation text,
   `apparent_age` → `identity.visual_age` when it parses, `expression` →
   `performance.expression_baseline`, `signature_detail` → a proposed rule) with status `proposed`
   and the recorded source; `current_outfit` becomes outfit `episode` and `active_outfit_id`.
   Operator-stated designs (Conan, 14.5) are entered as `operator` sources with their quote; the values
   they replace move to `alternatives`.
3. The version-1 object stays under `mutable_attributes.dna_v1` until the operator approves the profile;
   `immutable_traits` is regenerated from the profile only after that approval.
4. The entry stays in legacy reference mode: `reference_asset_ids` is not touched.

### 14.3 Typed references (step 1C)

1. Each legacy reference id becomes a `references[]` item of kind `legacy`, status `approved`, order
   kept.
2. The operator classifies each item (`canonical`, `turnaround`, `face_sheet`, …) through the bootstrap
   checklist, or rejects it.
3. Duplication and backup restore gain a profile asset-id remapper (every `asset_id` in `references[]`),
   with tests for version-1 and version-2 entries, before typed mode is enabled anywhere.
4. When no `legacy` item is left, the entry switches to typed mode and `reference_asset_ids` becomes the
   derived, approved-only list of 6.7.

### 14.4 Legacy adapter for shot state (step 1B, read-only)

1. A field set in `shots.shot_state` wins.
2. Legacy data maps only where its meaning is proven:

| Legacy text (per subject of `screen_direction`) | Mapped to |
|---|---|
| side word (`screen-left`, `center`, `screen-right`, `bên trái`, …) | `screen_position` |
| look verb + `left`/`right` | `eyeline.direction` |
| look verb + `camera` | `eyeline.direction = camera` |
| look verb + `at <CODE>` | `eyeline.target` |
| movement verb + direction (`walks screen-right`) | `movement_direction` |
| `away`, `back to camera`, `quay lưng` | nothing; shown as a hint to set `camera_view` (`CHARACTER_VIEW_UNSPECIFIED`) |
| anything else | `unknown` |

   The adapter re-reads the original text to know the verb class; the parser's single "facing" value is
   not used on its own. `camera_view` and `head_turn` are never mapped. `outfit_overrides[code]` (free
   text) is shown as an unlinked outfit until the operator links it to an outfit id.
3. Defaults: the active outfit; `camera_view` and `head_turn` `unknown`; regions from the shot-size
   defaults (8.4); intent from 6.4; scene link `story_start` for the project's first scene, else
   `continues_previous` with source `default` (8.2).

When `shot_state` and a legacy override both give an outfit, `shot_state` wins and the lint warns
`OUTFIT_DEFINED_TWICE`. The adapter never writes `shot_state`.

### 14.5 Decisions taken by the operator (2026-10-30)

1. **Conan's project target design:** spiky black hair, blue eyes, large black-rimmed glasses, white
   shirt, red bow tie, navy blazer, grey shorts, red sneakers with white trim, silver watch on the left
   wrist. Source: the operator's character prompt from an earlier conversation, quoted verbatim in the
   draft-3 review and recorded as `src_operator_conan_design` (3.1). The original prompt is not stored in
   this repository, so its date is not verified: `stated_at` is `null`, `captured_at` is 2026-10-30.
   The fan-wiki design stays as an alternative. The canonical image is approved separately; the existing
   first reference qualifies only if it matches this design (6.5).
2. **Still-image allocation by shot intent** (6.4, D27).
3. **Labelling and thresholds** as 13.4 (D29); the 4-shot video A/B run is preliminary (D7).

### 14.6 Assumptions not verified

- That the muse.ai image model follows a view sentence ("seen from behind, head turned over his left
  shoulder") and a turnaround sheet better than today's single front reference: to be measured in the
  Conan pilot. **View-following experiment (operator decision 2026-10-30):** front, head turned left,
  head turned right, three-quarter and profile, several images per case under the same conditions,
  judged independently for the face side and the gaze; recorded per model, version and configuration.
  One good image is no evidence. If the model does not follow, the prompt, the references or the check
  improve; the `visible_side` rule (D46) is never reversed to match the model.
- That the vision chat model can report regions seen and the five statuses reliably: to be measured on
  the labelled set (13.4).
- That actual clip timing follows the action beats closely enough for sampling and timing notes: to be
  measured in the intra-clip pilot; ranges may need widening.

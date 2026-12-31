# Agent-built GoodStretch routines

Give the user a GoodStretch link or a UTF-8 JSON file. To use JSON, open **Today → Quick Routines → Import JSON**, paste the text or choose the file, then select **Preview import**. The user can save the routine or run it once. Links open the same review after safety acknowledgement and any blocking check-in. Neither path starts a video on arrival.

## Routine format

```json
{
  "schema": "goodstretch.routine.v1",
  "name": "Desk break",
  "useYoutubeInAuto": false,
  "moves": [
    { "id": "U04", "hold": 20 },
    {
      "id": "custom:wall",
      "name": "Wall reset",
      "cue": "Keep your neck long.",
      "bilateral": false,
      "hold": 30,
      "rest": 15,
      "sets": 2,
      "video": { "id": "3xnRr1oUekI", "start": 5, "end": 25 }
    }
  ]
}
```

- Limit the document to **32,768 UTF-8 bytes**. The root is an object with a nonblank `name` (up to 80 characters) and a nonempty `moves` array. Omit `schema` for shorthand. If supplied, it must be `goodstretch.routine.v1`. Keys `__proto__`, `constructor` and `prototype` are forbidden at every level.
- Use a catalog `id` from the table for a built-in move. For a custom move supply a nonblank `name` (up to 80 characters). Its optional ID is `custom:` followed by 1–80 ASCII letters, digits, underscores or hyphens. Otherwise the app assigns an ID. Optional `cue` is up to 500 characters. Boolean `bilateral` defaults to false and repeats the hold on both sides. Catalog moves use the catalog's side rules.
- Every move accepts integer `hold` (5–300 seconds, default 30), `rest` (0–180 seconds, default 15) and `sets` (1–5, default 1). Repeats are allowed.
- To attach or override a video use **one** of `youtube` (string) or `video` (object). The object requires exactly one of `id` and `url`, and accepts optional integer `start` and `end` in seconds, plus `title` and `channel` strings up to 200 characters each. Times range from 0 to 43,200. End must exceed start, which defaults to zero. Explicit time fields override URL times.
- The optional boolean `useYoutubeInAuto` always starts unchecked in the review, even if the sender wrote `true`. The recipient can enable it there or in the saved routine editor. Only local backups retain the choice.

Use an 11-character YouTube ID containing ASCII letters, digits, underscores or hyphens. Accepted links include `https://youtube.com/watch?v=ID`, `https://youtu.be/ID`, `https://youtube.com/shorts/ID`, `https://youtube.com/embed/ID` and `https://youtube-nocookie.com/embed/ID`. A URL may specify `t=1m30s`, `t=45s` or `start=45` and an optional `end=120`. Use one start parameter. URL inputs are limited to 2,048 characters. The app stores only validated fields.

## Make a link

Use the recipient's hosted GoodStretch URL. This browser JavaScript function accepts the object above and creates an unpadded Base64URL fragment.

```js
function routineLink(appUrl, routine) {
  const bytes = new TextEncoder().encode(JSON.stringify(routine));
  if (bytes.length > 32768) throw Error("Routine too large");
  const token = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return appUrl.split("#")[0] + "#routine=" + token;
}
```

The fragment encodes readable data. Avoid sensitive information. If a messaging app truncates a long link, send the JSON file. **Share / Copy link** in a saved routine's editor copies the link on hosted builds. Local file builds copy the JSON. The Android app shares the JSON through the system share sheet and falls back to copying or displaying the JSON. On Android, paste the JSON into **Import JSON** to preview it.

Manual mode loads a video only after the user selects **Video**. With Auto playback enabled, a move uses its video override or the catalog video, which replaces coaching and ambient music. The user can switch back to local guidance for the rest of the session. Video timestamps control the clip independently of the exercise timer. Offline and local file sessions use local motion or a cue card.

## Built-in catalog

| ID | Exercise |
|---|---|
| E01 | Legs-Up-the-Wall 360° Breathing |
| E02 | Supine Pelvic Tilts |
| E03 | Knees-to-Chest Stretch |
| E04 | Cat-Cow Segmental Spine Flow |
| E05 | Supine Active Hamstring Sweep |
| E06 | Half-Kneeling Glute-Tuck Stretch |
| E07 | Wall Upright Bent-Knee Lift (L1) |
| E08 | Wall Single Straight-Leg Lift (L2) |
| E09 | Freestanding Upright Leg Lift (L3) |
| E10 | Glute Bridge with Pelvic Tuck |
| E11 | Dead Bug (Heel-Tap to Reach) |
| E12 | Bird-Dog Anti-Rotation Reach |
| S01 | Eccentric Touchdown / Heel-Elevated Split Squat |
| S02 | Hip Airplane |
| S03 | Copenhagen Adductor Plank |
| S04 | Ski-Tuck Isometric Wall Sit |
| S05 | Lateral Skater Bounds (Stick & Hold) |
| S06 | Ankle Dorsiflexion (Knee-to-Wall) |
| U01 | Wall Angels (Ribs-Down Scapular Slide) |
| U02 | Prone Y-T-W & Swimmers Floor Flow |
| U03 | Side-Lying Open-Book Thoracic Rotation |
| U04 | Wall Chin Tucks (Deep Neck Flexor Reset) |

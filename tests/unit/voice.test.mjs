import test from "node:test";
import assert from "node:assert/strict";
import { client } from "./_harness.mjs";
import { autoCountdownCue, autoMoveCue, createVoiceCoach } from "../../web/src/io/voice.js";

function mockSpeechHost() {
  const spoken = [];
  let cancels = 0;
  class MockUtterance {
    constructor(text) {
      this.text = text;
      this.lang = "";
      this.rate = 1;
      this.pitch = 1;
      this.volume = 1;
      this.voice = null;
    }
  }
  return {
    spoken,
    get cancels() { return cancels; },
    host: {
      SpeechSynthesisUtterance: MockUtterance,
      speechSynthesis: {
        getVoices: () => [
          { lang: "en-US", name: "English" },
          { lang: "zh-TW", name: "Mandarin" }
        ],
        cancel: () => { cancels++; },
        speak: u => { spoken.push(u); }
      }
    }
  };
}

test("autoMoveCue includes halfway/remaining progress and short posture cue", () => {
  assert.equal(
    autoMoveCue({ phase: "active", moveName: "Pelvic Tilts", cueShort: "Tilt gently.", cursor: 0, total: 6, bilateral: false }),
    "Pelvic Tilts. Tilt gently."
  );
  assert.equal(
    autoMoveCue({ phase: "active", moveName: "Hip Flexor", cueShort: "Tuck pelvis.", cursor: 0, total: 6, bilateral: true }),
    "Hip Flexor. Left side. Tuck pelvis."
  );
  assert.equal(
    autoMoveCue({ phase: "ready", moveName: "Cat-Cow", cueShort: "Move smoothly.", cursor: 3, total: 6 }),
    "Halfway there. Next up: Cat-Cow. Move smoothly."
  );
  assert.equal(
    autoMoveCue({ phase: "ready", moveName: "Glute Bridge", cueShort: "", cursor: 4, total: 6 }),
    "2 stretches left. Next up: Glute Bridge."
  );
  assert.equal(
    autoMoveCue({ phase: "ready", moveName: "Dead Bug", cueShort: "", cursor: 5, total: 6 }),
    "Last stretch. Next up: Dead Bug."
  );
});

test("autoCountdownCue announces halfway and 10 seconds left once per active phase", () => {
  const marks = new Set();
  assert.equal(autoCountdownCue({ phase: "ready", seconds: 15, remaining: 10, spokenMarks: marks }), null);
  assert.equal(autoCountdownCue({ phase: "active", seconds: 40, remaining: 20, spokenMarks: marks }), "Halfway.");
  assert.equal(autoCountdownCue({ phase: "active", seconds: 40, remaining: 20, spokenMarks: marks }), null);
  assert.equal(autoCountdownCue({ phase: "active", seconds: 40, remaining: 10, spokenMarks: marks }), "10 seconds left.");
  assert.equal(autoCountdownCue({ phase: "active", seconds: 40, remaining: 10, spokenMarks: marks }), null);
  assert.equal(autoCountdownCue({ phase: "active", seconds: 15, remaining: 10, spokenMarks: new Set() }), null);
});

test("voice coach respects voiceGuidance toggle, breath cooldown, and bilingual voice selection", () => {
  const app = client();
  assert.equal(app.state.voiceGuidance, true);
  assert.match(app.settingsView(), /id="voiceGuidance" checked/);

  const mock = mockSpeechHost();
  const coach = createVoiceCoach(mock.host, () => app.state.voiceGuidance !== false);

  assert.equal(coach.speak("Next up: Cat-Cow.", { priority: "high", lang: "en", now: 1000 }), true);
  assert.equal(mock.spoken.length, 1);
  assert.equal(mock.spoken[0].lang, "en-US");
  assert.equal(mock.spoken[0].voice.name, "English");

  // Breath cue within 3.4s of high-priority cue is suppressed to avoid talking over instructions
  assert.equal(coach.speak("Inhale", { priority: "breath", lang: "en", now: 3000 }), false);
  assert.equal(coach.speak("Exhale", { priority: "breath", lang: "en", now: 5000 }), true);
  assert.equal(mock.spoken.length, 2);

  // Traditional Chinese voice selection
  assert.equal(coach.speak("吸氣", { priority: "high", lang: "zh-Hant", now: 9000 }), true);
  assert.equal(mock.spoken[2].lang, "zh-TW");
  assert.equal(mock.spoken[2].voice.name, "Mandarin");

  // Turning off voice guidance suppresses speech and cancels active speech
  app.changeSetting({ target: { id: "voiceGuidance", checked: false } });
  assert.equal(app.state.voiceGuidance, false);
  assert.equal(coach.speak("10 seconds left.", { priority: "high", now: 12000 }), false);
  coach.stop();
  assert.ok(mock.cancels >= 1);
});

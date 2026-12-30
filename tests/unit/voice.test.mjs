import test from "node:test";
import assert from "node:assert/strict";
import { client } from "./_harness.mjs";
import {
  autoCountdownCue, autoMoveCue, createVoiceCoach, pickCalmVoice,
  resolveVoiceGender, resolveVoiceLang, voicePhrase
} from "../../web/src/io/voice.js";

function mockSpeechHost(voices) {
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
        getVoices: () => voices || [
          { lang: "en-US", name: "Samantha (Enhanced)", localService: true },
          { lang: "en-GB", name: "Daniel", localService: true },
          { lang: "zh-HK", name: "Sinji", localService: true },
          { lang: "zh-HK", name: "WanLung", localService: true }
        ],
        cancel: () => { cancels++; },
        speak: u => { spoken.push(u); }
      }
    }
  };
}

test("autoMoveCue supports calm English and natural Cantonese phrasing", () => {
  assert.equal(
    autoMoveCue({ phase: "active", moveName: "Pelvic Tilts", cueShort: "Tilt gently.", cursor: 0, total: 6, bilateral: false, voiceLang: "en" }),
    "Pelvic Tilts. Tilt gently."
  );
  assert.equal(
    autoMoveCue({ phase: "ready", moveName: "Cat-Cow", cueShort: "Move smoothly.", cursor: 3, total: 6, voiceLang: "en" }),
    "Halfway there. Next up: Cat-Cow. Move smoothly."
  );
  assert.equal(
    autoMoveCue({ phase: "ready", moveName: "貓牛式", cueShort: "平順移動。", cursor: 4, total: 6, voiceLang: "yue" }),
    "仲有 2 個動作。 下一個動作，貓牛式。 平順移動。"
  );
  assert.equal(
    autoMoveCue({ phase: "ready", moveName: "死蟲式", cueShort: "", cursor: 5, total: 6, voiceLang: "yue" }),
    "最後一個動作。 下一個動作，死蟲式。"
  );
  assert.equal(voicePhrase("Inhale", null, "yue"), "慢慢吸氣");
  assert.equal(voicePhrase("10 seconds left.", null, "yue"), "仲有 10 秒。");
});

test("autoCountdownCue announces halfway and 10 seconds left once per active phase", () => {
  const marks = new Set();
  assert.equal(autoCountdownCue({ phase: "ready", seconds: 15, remaining: 10, spokenMarks: marks, voiceLang: "en" }), null);
  assert.equal(autoCountdownCue({ phase: "active", seconds: 40, remaining: 20, spokenMarks: marks, voiceLang: "en" }), "Halfway.");
  assert.equal(autoCountdownCue({ phase: "active", seconds: 40, remaining: 20, spokenMarks: marks, voiceLang: "en" }), null);
  assert.equal(autoCountdownCue({ phase: "active", seconds: 40, remaining: 10, spokenMarks: marks, voiceLang: "en" }), "10 seconds left.");
  assert.equal(autoCountdownCue({ phase: "active", seconds: 40, remaining: 10, spokenMarks: marks, voiceLang: "en" }), null);
  assert.equal(autoCountdownCue({ phase: "active", seconds: 40, remaining: 20, spokenMarks: new Set(), voiceLang: "yue" }), "過咗一半。");
});

test("pickCalmVoice selects Male/Female voices for English and Cantonese with calm pacing", () => {
  const voices = [
    { lang: "en-US", name: "Samantha (Enhanced)", localService: true },
    { lang: "en-GB", name: "Daniel", localService: true },
    { lang: "zh-HK", name: "Sinji", localService: true },
    { lang: "zh-HK", name: "WanLung", localService: true }
  ];
  assert.equal(pickCalmVoice(voices, "en", "female").voice.name, "Samantha (Enhanced)");
  assert.equal(pickCalmVoice(voices, "en", "male").voice.name, "Daniel");
  assert.equal(pickCalmVoice(voices, "yue", "female").voice.name, "Sinji");
  assert.equal(pickCalmVoice(voices, "yue", "male").voice.name, "WanLung");

  assert.equal(resolveVoiceLang("auto", "en"), "en");
  assert.equal(resolveVoiceLang("auto", "zh-Hant"), "yue");
  assert.equal(resolveVoiceLang("yue", "en"), "yue");
  assert.equal(resolveVoiceGender("male", "female"), "male");
  assert.equal(resolveVoiceGender("female", "male"), "female");
});

test("voice coach honors Male/Female, English/Cantonese, calm cadence, cooldown, and mute toggle", () => {
  const app = client();
  assert.equal(app.state.voiceGuidance, true);
  assert.match(app.settingsView(), /id="voiceGuidance" checked.*id="voiceLang".*data-action="voiceGender".*data-action="testVoice"/s);

  const mock = mockSpeechHost();
  const coach = createVoiceCoach(mock.host, () => ({
    enabled: app.state.voiceGuidance !== false,
    lang: resolveVoiceLang(app.state.voiceLang, app.state.lang),
    gender: resolveVoiceGender(app.state.voiceGender, app.state.figure)
  }));

  // Calm female English default
  assert.equal(coach.speak("Next up: Cat-Cow.", { priority: "high", now: 1000 }), true);
  assert.equal(mock.spoken[0].voice.name, "Samantha (Enhanced)");
  assert.ok(mock.spoken[0].rate <= 0.9);

  // Breath cue within 3.4s cooldown is skipped
  assert.equal(coach.speak("Inhale", { priority: "breath", now: 3000 }), false);
  assert.equal(coach.speak("Exhale", { priority: "breath", now: 5000 }), true);

  // Switch to Male Cantonese in Settings
  app.changeSetting({ target: { id: "voiceLang", value: "yue" } });
  app.settingsActions.voiceGender("male");
  assert.equal(coach.speak("慢慢吸氣", { priority: "high", now: 9000 }), true);
  assert.equal(mock.spoken[2].lang, "zh-HK");
  assert.equal(mock.spoken[2].voice.name, "WanLung");
  assert.ok(mock.spoken[2].rate <= 0.92 && mock.spoken[2].pitch < 1);

  // Fallback pitch shaping when device only has female Cantonese voice
  const singleCantonese = mockSpeechHost([{ lang: "zh-HK", name: "Sinji", localService: true }]);
  const maleFallback = createVoiceCoach(singleCantonese.host, () => ({ enabled: true, lang: "yue", gender: "male" }));
  maleFallback.speak("慢慢吸氣", { priority: "high", now: 1000 });
  assert.equal(singleCantonese.spoken[0].voice.name, "Sinji");
  assert.ok(singleCantonese.spoken[0].pitch <= 0.86);

  // Muting voice disables speech
  app.changeSetting({ target: { id: "voiceGuidance", checked: false } });
  assert.equal(app.state.voiceGuidance, false);
  assert.equal(coach.speak("仲有 10 秒。", { priority: "high", now: 12000 }), false);
  coach.stop();
  assert.ok(mock.cancels >= 1);
});

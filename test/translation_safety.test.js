const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { loadConfig } = require("../src/config");
const { parseStremioId } = require("../src/media");
const { prepareTranslationInput } = require("../src/translationInput");
const { translationSources } = require("../src/translationSources");
const { createApp } = require("../src/app");

const srt = value => "1\n00:00:01,000 --> 00:00:02,000\n" + value + "\n";
const vtt = (...values) => "WEBVTT\n\n" + values.map((value, i) =>
  (i + 1) + "\n00:00:01.000 --> 00:00:03.000\n" + value + "\n").join("\n");

test("skip invalid tracks, binary, mojibake, encoded data and nonsense without an LLM", () => {
  const bad = ["\ufffd\ufffd\ufffd", "Ã©Ã©Ã§Ã±", "Ø§Ù„Ø¹Ø±Ø¨ÙŠØ©", "x\0\0\0", "ZXJyb3IxNzQ3NzU4Mjc2ODA3MTM0", "XQZLMPTRKD", "asdjklqwerty", "x x m b b l m k l", "123456789", "m -9 0 b 10 0 9 7 20 -20", "!la[math.random(4)]!"];
  for (const text of bad) assert.equal(prepareTranslationInput(srt(text), "srt"), null, text);
  assert.equal(prepareTranslationInput("<html>rate limited</html>", "srt"), null);
  assert.equal(prepareTranslationInput("WEBVTT\n\nNOTE no subtitles", "vtt"), null);
});

test("filter drawing commands, syllable effects, templates and damaged lines without changing dialogue times", () => {
  const raw = vtt("<v.NOTE><b>m -1.50 2 b 12 3 -2 0 2 0</b></v>", "<v.Lyrics_JPN>ka</v>", "!la[math.random(4)]!",
    "¿Qué pasó?\n\ufffd\ufffd\ufffd", "<v.Default>أين أنت؟</v>", "待って！", "OK");
  const result = prepareTranslationInput(raw, "vtt", "ara");
  assert.match(result, /^WEBVTT/);
  assert.doesNotMatch(result, /m -1|Lyrics|random|\ufffd/);
  assert.match(result, /00:00:01.000 --> 00:00:03.000\n¿Qué pasó/);
  for (const word of ["أين أنت؟", "待って！", "OK"]) assert.ok(result.includes(word));
});

test("drop repeated syllable effects and merge identical contiguous WebVTT animation frames", () => {
  const text = vtt(...Array.from({ length: 15 }, (_, i) => String.fromCharCode(i + 97)));
  assert.equal(prepareTranslationInput(text, "vtt"), null);
  const merged = prepareTranslationInput("WEBVTT\n\n00:00.010 --> 00:00.050\nHello\n\n00:00.050 --> 00:02.200\nHello\n", "vtt");
  assert.match(merged, /00:00.010 --> 00:02.200/);
  assert.equal(merged.match(/Hello/g).length, 1);
});

test("keep ASS/SSA dialogue and header, including commas, while skipping drawings and comments", () => {
  const fields = "Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,";
  for (const format of ["ass", "ssa"]) {
    const raw = ["[Script Info]", "[Events]", "Comment: ignored", fields + "{\\p1}m 1 1 l 2 1",
      fields + "{\\p1}m 10 20 l 0 5{\\p0}Wait, Nina!\\Nこんにちは"].join("\n");
    const clean = prepareTranslationInput(raw, format);
    assert.equal(clean, ["[Script Info]", "[Events]", fields + "Wait, Nina!\\Nこんにちは"].join("\n"));
  }
});

test("use previous provider from old metadata even when results have the same name and a low display limit", () => {
  const config = loadConfig({ SOURCE_LANGUAGES: "eng", TARGET_LANGUAGE: "chi", MAX_SUBTITLES_PER_LANGUAGE: "1" });
  const found = [
    { fileId: "v3_new", languageCode: "eng", name: "release" },
    { fileId: "v3_other", languageCode: "spa", name: "release", downloads: 1000 },
    { fileId: "scs_new", languageCode: "spa", name: "release" },
    { fileId: "scs_target", languageCode: "chi" }
  ];
  const previous = { sourceFileId: "scs_old", sourceLanguage: "es" };
  assert.deepEqual(translationSources(found, config, previous, "").map(s => s.sourceFileId), ["scs_new", "v3_other", "v3_new"]);
  assert.equal(translationSources(found, config, null, "")[0].sourceFileId, "v3_new");
});

test("try another source before translation and persist the actual winner across restarts, scoped to an episode", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "luna-track-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = loadConfig({ DATA_DIR: dir, ENABLE_TRANSLATION: "true", TARGET_LANGUAGE: "chi", SOURCE_LANGUAGES: "eng" });
  let calls = 0;
  const downloads = [];
  const provider = {
    async search(media) {
      return [
        { fileId: "v3_" + media.episode, languageCode: "eng", name: "english" },
        { fileId: "subdl_" + media.episode, languageCode: "spa", name: "spanish", rating: 10 },
        { fileId: "scs_" + media.episode, languageCode: "spa", name: "show.hd-TeamA" }
      ];
    },
    async download(id) {
      downloads.push(id);
      return { content: srt(id === "scs_1" ? "Hola, Nina!" : "m 0 0 l 100 30"), format: "srt" };
    }
  };
  const contextweaveCli = {
    async run({ inputPath, outputPath }) {
      calls++;
      assert.match(await fs.readFile(inputPath, "utf8"), /Hola, Nina!/);
      await fs.writeFile(outputPath, srt("你好，妮娜！"));
      return { book_id: "luna-test" };
    }
  };
  async function start() {
    const app = createApp({ config, provider, contextweaveCli });
    const server = await new Promise(resolve => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    t.after(() => server.close());
    return { manager: app.locals.translationManager, async url(id) {
      const response = await fetch("http://127.0.0.1:" + server.address().port + "/subtitles/series/" + id + ".json");
      return (await response.json()).subtitles[0].url;
    } };
  }
  const first = await start();
  const url = await first.url("tt2345:1:1");
  assert.match(url, /translate\/v3_1/);
  await (await fetch(url)).text();
  await first.manager.waitForAll();
  assert.deepEqual(downloads, ["v3_1", "subdl_1", "scs_1"]);
  assert.equal(calls, 1);
  const second = await start();
  const metadata = await second.manager.previousSource(parseStremioId("series", "tt2345:1:2"), "chi");
  assert.equal(metadata.sourceLanguage, "spa");
  assert.equal(metadata.sourceProvider, "stremio-community-subtitles");
  assert.equal(metadata.sourceGroup, "teama");
  assert.equal(await second.manager.previousSource(parseStremioId("series", "tt2345:1:2"), "fre"), null);
  for (const id of ["tt2345:2:2", "tt8888:1:2", "tt2345:1:3"]) assert.match(await second.url(id), /translate\/v3_/);
  const next = await second.url("tt2345:1:2");
  assert.match(next, /translate\/scs_2/);
  await (await fetch(next)).text();
  await second.manager.waitForAll();
  assert.match(await (await fetch(next)).text(), /未调用模型/);
  assert.equal(calls, 1);
  assert.equal(await second.manager.previousSource(parseStremioId("series", "tt2345:1:3"), "chi"), null);
  assert.match(await (await fetch(url)).text(), /你好/);
  assert.equal(calls, 1);
});

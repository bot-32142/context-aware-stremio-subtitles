const { normalizeLanguageCode } = require("./languages");
const { parseReleaseMetadata, rankAndLimitSubtitles } = require("./subtitleRanking");

function providerOf(fileId) {
  const prefix = String(fileId || "").split("_", 1)[0];
  if (prefix === "v3") return "opensubtitles-v3";
  if (prefix === "scs") return "stremio-community-subtitles";
  return ["subdl", "subsource", "subsro", "wyzie"].includes(prefix) ? prefix : "";
}

function translationSources(found, config, previous, filename) {
  const targets = new Set(config.targetLanguages.map(normalizeLanguageCode));
  const preferred = new Set(config.sourceLanguages.map(normalizeLanguageCode));
  const lastLanguage = normalizeLanguageCode(previous?.sourceLanguage);
  const lastProvider = previous?.sourceProvider || providerOf(previous?.sourceFileId);
  // Consider providers before the display cutoff and cross-provider deduplication.
  const eligible = found.filter(sub => {
    const language = normalizeLanguageCode(sub?.languageCode);
    return sub?.fileId && language && !targets.has(language) &&
      !(config.excludeHearingImpairedSubtitles && sub.hearing_impaired);
  });
  const ranked = rankAndLimitSubtitles(eligible, { filename, maxPerLanguage: eligible.length });
  const sources = ranked.map(sub => {
    const sourceLanguage = normalizeLanguageCode(sub.languageCode);
    const sourceProvider = sub.provider || providerOf(sub.fileId);
    const sourceGroup = parseReleaseMetadata(sub.name).group;
    const priority =
      (sourceLanguage === lastLanguage ? 16 : 0) +
      (preferred.has(sourceLanguage) ? 8 : 0) +
      (sub.hashMatch ? 4 : 0) +
      (lastProvider && sourceProvider === lastProvider ? 2 : 0) +
      (sourceGroup && sourceGroup === previous?.sourceGroup ? 1 : 0);
    return { sourceFileId: sub.fileId, sourceLanguage, sourceProvider, sourceGroup, format: sub.format, priority };
  });
  sources.sort((a, b) => b.priority - a.priority);
  const seen = new Set();
  const candidates = [];
  for (const source of sources) {
    if (seen.has(source.sourceFileId)) continue;
    seen.add(source.sourceFileId);
    candidates.push(source);
    if (candidates.length === 4) break;
  }
  return candidates;
}

module.exports = { providerOf, translationSources };

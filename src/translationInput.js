// Inspect only the dialogue of a timed track. Raw downloads remain untouched.
const timing = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{2,3})\s+-->\s+((?:\d+:)?\d{1,2}:\d{2}[.,]\d{2,3})(.*)$/;
const vector = /^[mnlbspc]\s+-?[\d.]+\s+-?[\d.]+(?:\s+[mnlbspc]|\s+-?[\d.]+){1,}/i;
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/g;

function isGarbage(text) {
  if (!text || text.length > 4096) return true;
  const damaged = (text.match(controls) || []).length;
  if (damaged >= 2 || damaged > text.length * 0.1) return true;
  if ((text.match(/[ÃÂÐÑØÙã][\u0080-\u00bf\u2010-\u203f]|â€|ï¿½/g) || []).length >= 2) return true;
  const letters = (text.match(/\p{L}/gu) || []).length;
  if (!letters || (text.length >= 15 && letters / text.length < 0.16)) return true;
  if (/^[a-zA-Z\d+/=]+$/.test(text) && text.length > 14 &&
      (text.match(/\d/g) || []).length >= 4 && (text.match(/[A-Z]/g) || []).length >= 3) return true;
  if (/^[\sA-Za-z\d+/=_-]{24,}$/.test(text) && !/\s/.test(text) && /\d/.test(text)) return true;
  if (/^[a-z]{40,}$/i.test(text) || /^[bcdfghjklmnpqrstvwxz]{8,}$/i.test(text)) return true;
  if (/^[a-z\s]{8,}$/i.test(text) && (text.match(/asd[fgh]?|qwer(?:ty)?|zxcv?|hjkl|jkl/gi) || []).length >= 2) return true;
  if (/^([a-z\d]{1,5})\1{4,}$/i.test(text)) return true;
  if (/^[a-z\s]{12,}$/i.test(text) && (text.match(/[bcdfghjklmnpqrstvwxz]{5,}/gi) || []).length >= 2) return true;
  if (/^(?:[a-z]\s+){7,}[a-z]$/i.test(text)) return true;
  if (/^(?:[a-z\d]{1,4}\s+){3,}[a-z\d]{1,4}$/i.test(text) && !/[aeiouy]/i.test(text)) return true;
  return false;
}

function cleanDialogue(raw, stats, style = "") {
  let drawing = false;
  const kept = [];
  for (const line of raw.split(/\n|\\[Nn]/)) {
    // Native ASS drawings can end mid-cue. WebVTT conversions can lose the
    // drawing tag while retaining the path itself, often inside <v> or <b>.
    let visible = "";
    let output = "";
    for (const part of line.split(/(\{\\[^}]*\})/g)) {
      if (part.startsWith("{\\")) {
        const toggles = [...part.matchAll(/\\p(\d+)/gi)];
        if (toggles.length) drawing = Number(toggles.at(-1)[1]) > 0;
        else if (!drawing) output += part;
      } else if (!drawing) {
        output += part;
        visible += part;
      }
    }
    const plain = visible.replace(/<[^>\n]{1,256}>/g, "").replace(/&nbsp;|\\h/g, " ").trim();
    if (!plain || vector.test(plain) || /^![^!]*\[[^!]*\][^!]*!$/.test(plain)) continue;
    if (/^[a-z]{1,4}$/i.test(plain) && /lyrics|karaoke|ro-ed|\\[kK]\d|<v[. ](?:op|ed)[-_]/i.test(style + " " + line)) continue;
    if (isGarbage(plain)) {
      if ((plain.length >= 5 && /\p{L}/u.test(plain)) || /[\ufffd\x00]/.test(plain)) stats.damaged++;
      continue;
    }
    if (/[a-z]/i.test(plain) && /[丿丶彡ゞ]|[a-z][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+[a-z']/iu.test(plain)) {
      stats.mixed++;
    }
    stats.lines++;
    kept.push(output.replace(controls, "").trim());
  }
  return kept;
}

function cleanTimed(text, format, stats) {
  const cues = [];
  const seen = new Set();
  for (const block of text.trim().split(/\n[ \t]*\n+/)) {
    const lines = block.split("\n");
    if (/^(?:NOTE(?:\s|$)|STYLE$|REGION$)/.test(lines[0])) continue;
    const index = lines[0].includes("-->") ? 0 : 1;
    const match = lines[index]?.trim().match(timing);
    if (!match) continue;
    const body = cleanDialogue(lines.slice(index + 1).join("\n"), stats).join("\n");
    if (!body) continue;
    const [, start, end, settings] = match;
    const identity = [start, end, body].join("|");
    if (seen.has(identity)) continue;
    seen.add(identity);
    const prev = cues.at(-1);
    // Collapse identical animation frames only if their timing is contiguous.
    if (prev && prev.end === start && prev.body === body) {
      prev.end = end;
    } else {
      cues.push({ start, end, settings, body });
    }
  }

  // Unlabelled syllable effects are common in transcoded karaoke. Keep short
  // replies unless the track has a dense sequence of tiny Latin fragments.
  const result = [];
  let fragments = [];
  function flush() {
    if (fragments.length < 12) result.push(...fragments);
    fragments = [];
  }
  for (const cue of cues) {
    if (/^[a-z]{1,3}$/i.test(cue.body.replace(/<[^>]{1,256}>|\{\\[^}]*\}/g, "").trim())) {
      fragments.push(cue);
    } else {
      flush();
      result.push(cue);
    }
  }
  flush();
  if (!result.length || result.every(c => /^[a-z]$/i.test(c.body.trim()))) return "";
  const header = format === "vtt" ? "WEBVTT\n\n" : "";
  return header + result.map((c, i) => [i + 1, c.start + " --> " + c.end + c.settings, c.body].join("\n")).join("\n\n") + "\n";
}

function cleanAss(text, stats) {
  let count = 0;
  const output = [];
  for (const line of text.split("\n")) {
    if (/^\s*Comment:/i.test(line)) continue;
    if (!/^\s*Dialogue:/i.test(line)) {
      output.push(line);
      continue;
    }
    const fields = line.split(",");
    if (fields.length < 10 || !/^\d+:\d\d:\d\d[.]\d{2,3}$/.test(fields[1].trim()) ||
        !/^\d+:\d\d:\d\d[.]\d{2,3}$/.test(fields[2].trim())) continue;
    const body = cleanDialogue(fields.slice(9).join(","), stats, fields[3]).join("\\N");
    if (!body) continue;
    output.push([...fields.slice(0, 9), body].join(","));
    count++;
  }
  return count ? output.join("\n") : "";
}

function prepareTranslationInput(content, format, language = "") {
  if (typeof content !== "string" || !content || content.length > 16 * 1024 * 1024) return null;
  const text = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const stats = { lines: 0, damaged: 0, mixed: 0 };
  const cleaned = ["ass", "ssa"].includes(format) ? cleanAss(text, stats) : cleanTimed(text, format, stats);
  if (!cleaned || !stats.lines || stats.damaged > Math.max(2, stats.lines * 0.25)) return null;
  if (/^en(g)?$/i.test(language) && stats.mixed >= 5 && stats.mixed > stats.lines * 0.02) return null;
  return cleaned;
}

module.exports = { prepareTranslationInput };

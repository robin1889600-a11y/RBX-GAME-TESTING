const { fetchText, extractYoutubeId } = require("./downsub");

function escapeRegex(input) {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeText(text) {
  return (text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compactText(text) {
  return normalizeText(text).replace(/\s+/g, "");
}

const KNOWN_ANIME_GAME_TITLES = [
  "anime vanguards",
  "anime squadrons",
  "anime overload",
  "anime last stand",
  "anime defenders",
  "anime reborn",
  "anime adventures",
  "anime rangers x",
  "anime ranger x",
  "all star tower defense",
  "all star tower defense x",
];

function getTextFromRuns(value) {
  if (!value) {
    return "";
  }
  if (typeof value.simpleText === "string") {
    return value.simpleText;
  }
  if (Array.isArray(value.runs)) {
    return value.runs.map((item) => item.text || "").join("").trim();
  }
  return "";
}

function parseDurationSeconds(durationText) {
  if (!durationText || !/^\d{1,2}:\d{2}(?::\d{2})?$/.test(durationText)) {
    return null;
  }
  const parts = durationText.split(":").map(Number);
  return parts.reduce((total, part) => total * 60 + part, 0);
}

function extractJsonAfterMarker(html, marker) {
  const startIndex = html.indexOf(marker);
  if (startIndex < 0) {
    throw new Error(`Could not find marker: ${marker}`);
  }

  let cursor = startIndex + marker.length;
  while (cursor < html.length && /\s/.test(html[cursor])) {
    cursor += 1;
  }

  if (html[cursor] !== "{") {
    throw new Error(`Could not find opening JSON brace after marker: ${marker}`);
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  let endIndex = cursor;

  for (; endIndex < html.length; endIndex += 1) {
    const char = html[endIndex];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === "\"") {
        inString = false;
      }
      continue;
    }

    if (char === "\"") {
      inString = true;
      continue;
    }

    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        endIndex += 1;
        break;
      }
    }
  }

  return JSON.parse(html.slice(cursor, endIndex));
}

function collectVideoRenderers(node, output = []) {
  if (!node || typeof node !== "object") {
    return output;
  }

  if (node.videoRenderer) {
    output.push(node.videoRenderer);
  }

  if (Array.isArray(node)) {
    for (const item of node) {
      collectVideoRenderers(item, output);
    }
    return output;
  }

  for (const value of Object.values(node)) {
    collectVideoRenderers(value, output);
  }

  return output;
}

function mapRendererToCandidate(renderer, searchQuery) {
  const videoId = renderer.videoId;
  const title = getTextFromRuns(renderer.title);
  const channelName = getTextFromRuns(renderer.ownerText) || getTextFromRuns(renderer.longBylineText);
  const descriptionSnippet =
    getTextFromRuns(renderer.detailedMetadataSnippets?.[0]?.snippetText) ||
    getTextFromRuns(renderer.descriptionSnippet) ||
    "";
  const durationText =
    getTextFromRuns(renderer.lengthText) ||
    getTextFromRuns(renderer.thumbnailOverlays?.[0]?.thumbnailOverlayTimeStatusRenderer?.text);
  const publishedText = getTextFromRuns(renderer.publishedTimeText);

  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title,
    channelName,
    descriptionSnippet,
    durationText,
    durationSeconds: parseDurationSeconds(durationText),
    publishedText,
    searchQuery,
  };
}

function buildSearchQueries(gameName) {
  const base = gameName.trim();
  return [
    { query: base, tier: "core" },
    { query: `${base} gameplay`, tier: "core" },
    { query: `${base} release`, tier: "core" },
    { query: `${base} update`, tier: "core" },
    { query: `${base} guide`, tier: "extended" },
    { query: `${base} beginner`, tier: "extended" },
    { query: `${base} afk`, tier: "extended" },
    { query: `${base} tier list`, tier: "extended" },
  ];
}

function detectConflictingGameTitles(gameName, fields) {
  const target = normalizeText(gameName);
  const text = fields.map((item) => normalizeText(item)).join(" | ");
  return KNOWN_ANIME_GAME_TITLES.filter((title) => title !== target && text.includes(title));
}

async function searchYoutubeVideos(query, limit = 5) {
  const html = await fetchText(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`);
  const initialData = extractJsonAfterMarker(html, "var ytInitialData = ");
  const renderers = collectVideoRenderers(initialData);
  const candidates = renderers.map((renderer) => mapRendererToCandidate(renderer, query)).filter((item) => item.videoId);

  const deduped = [];
  const seen = new Set();
  for (const item of candidates) {
    if (seen.has(item.videoId)) {
      continue;
    }
    seen.add(item.videoId);
    deduped.push(item);
    if (deduped.length >= limit) {
      break;
    }
  }

  return deduped;
}

function buildGameMatchers(gameName) {
  const normalizedGameName = normalizeText(gameName);
  const compactGameName = compactText(gameName);
  const tokens = normalizedGameName.split(" ").filter((token) => token.length > 2);
  const exactRegex = new RegExp(`\\b${escapeRegex(normalizedGameName).replace(/\s+/g, "\\s+")}\\b`, "i");
  return { normalizedGameName, compactGameName, tokens, exactRegex };
}

function buildCandidateDiagnostics(candidate, gameName) {
  const { normalizedGameName, compactGameName, tokens, exactRegex } = buildGameMatchers(gameName);
  const titleNormalized = normalizeText(candidate.title);
  const descriptionNormalized = normalizeText(candidate.descriptionSnippet);
  const channelNormalized = normalizeText(candidate.channelName);
  const titleCompact = compactText(candidate.title);
  const descriptionCompact = compactText(candidate.descriptionSnippet);
  const channelCompact = compactText(candidate.channelName);

  const titleHasExactGameName = exactRegex.test(titleNormalized) || titleCompact.includes(compactGameName);
  const descriptionHasExactGameName =
    descriptionNormalized.includes(normalizedGameName) || descriptionCompact.includes(compactGameName);
  const channelHasExactGameName =
    channelNormalized.includes(normalizedGameName) || channelCompact.includes(compactGameName);
  const titleTokenHits = tokens.filter((token) => titleNormalized.includes(token)).length;
  const descriptionTokenHits = tokens.filter((token) => descriptionNormalized.includes(token)).length;
  const channelTokenHits = tokens.filter((token) => channelNormalized.includes(token)).length;
  const exactMatchCount = [titleHasExactGameName, descriptionHasExactGameName, channelHasExactGameName].filter(Boolean).length;

  return {
    titleNormalized,
    descriptionNormalized,
    channelNormalized,
    titleHasExactGameName,
    descriptionHasExactGameName,
    channelHasExactGameName,
    titleTokenHits,
    descriptionTokenHits,
    channelTokenHits,
    exactMatchCount,
  };
}

function scoreCandidate(candidate, gameName) {
  const diagnostics = buildCandidateDiagnostics(candidate, gameName);
  const {
    titleNormalized,
    descriptionNormalized,
    channelNormalized,
    titleHasExactGameName,
    descriptionHasExactGameName,
    channelHasExactGameName,
    titleTokenHits,
    descriptionTokenHits,
    exactMatchCount,
  } = diagnostics;
  const { tokens } = buildGameMatchers(gameName);

  const rejectReasons = [];
  const matchSignals = [];
  let score = 0;

  const conflictingGames = detectConflictingGameTitles(gameName, [
    candidate.title,
    candidate.descriptionSnippet,
    candidate.channelName,
  ]);
  if (conflictingGames.length > 0) {
    rejectReasons.push(`conflicting game match: ${conflictingGames.join(", ")}`);
  }

  const blockedWords = ["ost", "music", "edit", "meme", "reaction"];
  if (blockedWords.some((word) => new RegExp(`\\b${escapeRegex(word)}\\b`, "i").test(titleNormalized))) {
    rejectReasons.push("low-value title keyword");
  }

  if (!candidate.durationSeconds || candidate.durationSeconds < 120) {
    rejectReasons.push("duration under 2 minutes");
  }

  if (!titleHasExactGameName && !descriptionHasExactGameName && !channelHasExactGameName) {
    rejectReasons.push("exact game name not found in title, description, or channel");
  }

  if (!titleHasExactGameName && !descriptionHasExactGameName && candidate.searchTier === "extended") {
    rejectReasons.push("extended query result without exact game name");
  }

  if (titleHasExactGameName) {
    score += 35;
    matchSignals.push("title exact match");
  } else if (titleTokenHits >= Math.max(2, Math.min(tokens.length, 2))) {
    score += 8;
    matchSignals.push("title token match");
  } else {
    score -= 8;
  }

  if (descriptionHasExactGameName) {
    score += 15;
    matchSignals.push("description exact match");
  } else if (descriptionTokenHits > 0) {
    score += Math.min(4, descriptionTokenHits * 2);
    matchSignals.push("description token match");
  }

  if (channelHasExactGameName) {
    score += 15;
    matchSignals.push("channel exact match");
  }

  if (!titleHasExactGameName && descriptionHasExactGameName) {
    score += 8;
    matchSignals.push("description-led candidate");
  }

  const themeWords = ["gameplay", "guide", "update", "release", "beginner", "afk", "farm", "tier list", "review"];
  const themeHits = themeWords.filter(
    (word) => titleNormalized.includes(word) || descriptionNormalized.includes(word)
  ).length;
  if (themeHits > 0) {
    score += Math.min(20, themeHits * 5);
    matchSignals.push("theme keyword match");
  }

  if (candidate.durationSeconds >= 300 && candidate.durationSeconds <= 2400) {
    score += 10;
    matchSignals.push("good duration");
  } else if (candidate.durationSeconds >= 120 && candidate.durationSeconds < 300) {
    score += 5;
  } else if (candidate.durationSeconds > 2400) {
    score += 3;
  }

  if (channelNormalized.includes("anime") || channelNormalized.includes("gaming")) {
    score += 3;
  }

  if (!titleHasExactGameName && exactMatchCount < 2) {
    score -= 6;
  }

  const confidence =
    exactMatchCount >= 2 || titleHasExactGameName ? "high" : descriptionHasExactGameName || channelHasExactGameName ? "medium" : "low";

  return {
    ...candidate,
    score,
    confidence,
    rejectReasons,
    matchSignals,
    diagnostics: {
      titleHasExactGameName,
      descriptionHasExactGameName,
      channelHasExactGameName,
      titleTokenHits,
      descriptionTokenHits,
      exactMatchCount,
    },
    selected: false,
  };
}

function dedupeCandidates(candidates) {
  const deduped = [];
  const seen = new Set();
  for (const item of candidates) {
    const key = item.videoId || extractYoutubeId(item.url) || item.url;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(item);
  }
  return deduped;
}

async function searchAndRankVideos(gameName, options = {}) {
  const maxPerQuery = options.maxPerQuery || 5;
  const maxCandidates = options.maxCandidates || 30;

  const queries = buildSearchQueries(gameName);
  const rawCandidates = [];
  for (const querySpec of queries) {
    const candidates = await searchYoutubeVideos(querySpec.query, maxPerQuery);
    rawCandidates.push(
      ...candidates.map((candidate) => ({
        ...candidate,
        searchTier: querySpec.tier,
      }))
    );
  }

  const deduped = dedupeCandidates(rawCandidates).slice(0, maxCandidates);
  const scoredCandidates = deduped.map((candidate) => scoreCandidate(candidate, gameName));
  const ranked = scoredCandidates
    .filter((candidate) => candidate.rejectReasons.length === 0)
    .sort((left, right) => right.score - left.score);

  return {
    queries,
    rawCandidates: deduped,
    scoredCandidates,
    rankedCandidates: ranked,
  };
}

module.exports = {
  normalizeText,
  buildSearchQueries,
  searchYoutubeVideos,
  buildCandidateDiagnostics,
  scoreCandidate,
  searchAndRankVideos,
};

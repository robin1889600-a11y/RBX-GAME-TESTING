const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DOWNSUB_SECRET = process.env.DOWNSUB_SECRET || "";
const DEFAULT_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchText(url, options = {}) {
  const retries = options.retries ?? 5;
  const retriableStatuses = new Set(options.retriableStatuses || [429, 500, 502, 503, 504]);
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const response = await fetch(url, { headers: DEFAULT_HEADERS });
    if (response.ok) {
      return response.text();
    }

    if (retriableStatuses.has(response.status) && attempt < retries) {
      await sleep(1500 * (attempt + 1));
      continue;
    }

    throw new Error(`Request failed: ${response.status} ${response.statusText} -> ${url}`);
  }

  throw new Error(`Request failed after retries -> ${url}`);
}

async function fetchJson(url) {
  const text = await fetchText(url);
  return JSON.parse(text);
}

function extractYoutubeId(input) {
  const raw = input.trim();

  try {
    const parsed = new URL(raw);
    if (parsed.hostname.includes("youtu.be")) {
      return parsed.pathname.replace(/\//g, "").trim();
    }

    if (parsed.searchParams.get("v")) {
      return parsed.searchParams.get("v");
    }

    const embedMatch = parsed.pathname.match(/\/(?:embed|shorts|live)\/([^/?]+)/);
    if (embedMatch) {
      return embedMatch[1];
    }
  } catch {
    const looseMatch = raw.match(/(?:v=|youtu\.be\/|embed\/|shorts\/|live\/)([A-Za-z0-9_-]{11})/);
    if (looseMatch) {
      return looseMatch[1];
    }
  }

  return null;
}

function deriveKeyAndIv(passphrase, salt) {
  const buffers = [];
  let current = Buffer.alloc(0);

  while (Buffer.concat(buffers).length < 48) {
    const md5 = crypto.createHash("md5");
    md5.update(current);
    md5.update(Buffer.from(passphrase, "utf8"));
    md5.update(salt);
    current = md5.digest();
    buffers.push(current);
  }

  const derived = Buffer.concat(buffers);
  return {
    key: derived.subarray(0, 32),
    iv: derived.subarray(32, 48),
  };
}

function encodeForDownsub(value, passphrase = DOWNSUB_SECRET) {
  const salt = crypto.randomBytes(8);
  const { key, iv } = deriveKeyAndIv(passphrase, salt);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  const plainText = JSON.stringify(value);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(plainText, "utf8")), cipher.final()]);
  const payload = JSON.stringify({
    ct: encrypted.toString("base64"),
    iv: iv.toString("hex"),
    s: salt.toString("hex"),
  });

  return Buffer.from(payload, "utf8")
    .toString("base64")
    .replace("+", "-")
    .replace("/", "_")
    .replace("=", "");
}

function sanitizeFilename(value) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001F]/g, " ").replace(/\s+/g, " ").trim();
}

function slugify(value) {
  return value
    .normalize("NFKD")
    .replace(/[^\w\u4e00-\u9fa5-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "report";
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

function pickSubtitleTrack(data, preferredLangs) {
  const allTracks = [
    ...(Array.isArray(data.subtitles) ? data.subtitles.map((track) => ({ ...track, trackType: "subtitles" })) : []),
    ...(Array.isArray(data.subtitlesAutoTrans)
      ? data.subtitlesAutoTrans.map((track) => ({ ...track, trackType: "subtitlesAutoTrans" }))
      : []),
  ];

  if (allTracks.length === 0) {
    return null;
  }

  for (const preferred of preferredLangs) {
    const exact = allTracks.find(
      (track) => track.code === preferred || track.name.toLowerCase() === preferred.toLowerCase()
    );
    if (exact) {
      return exact;
    }
  }

  const englishLike = allTracks.find((track) => /^en\b/i.test(track.code) || /english/i.test(track.name));
  if (englishLike) {
    return englishLike;
  }

  const chineseLike = allTracks.find((track) => /^zh\b/i.test(track.code) || /chinese/i.test(track.name));
  if (chineseLike) {
    return chineseLike;
  }

  return allTracks[0];
}

async function getDownsubInfoByVideoId(videoId) {
  if (!DOWNSUB_SECRET) {
    throw new Error("DownSub secret is not configured");
  }
  const encodedId = encodeForDownsub(videoId);
  const info = await fetchJson(`https://get-info.downsub.com/${encodedId}`);
  if (!info || (info.state !== 1 && info.state !== 2)) {
    throw new Error(`DownSub returned no usable subtitle metadata for video ${videoId}`);
  }
  return info;
}

async function getDownsubInfoByUrl(videoUrl) {
  const videoId = extractYoutubeId(videoUrl);
  if (!videoId) {
    throw new Error(`Could not extract YouTube video ID from ${videoUrl}`);
  }
  return getDownsubInfoByVideoId(videoId);
}

async function getYoutubeCaptionInfoByVideoId(videoId) {
  const html = await fetchText(`https://www.youtube.com/watch?v=${videoId}`);
  const playerResponse = extractJsonAfterMarker(html, "ytInitialPlayerResponse = ");
  const captionTracks =
    playerResponse?.captions?.playerCaptionsTracklistRenderer?.captionTracks?.map((track) => ({
      name: track.name?.simpleText || getTextFromRuns(track.name) || track.languageCode,
      code: track.languageCode,
      baseUrl: track.baseUrl,
      trackType: track.kind === "asr" ? "youtube_auto" : "youtube",
    })) || [];

  return {
    state: captionTracks.length > 0 ? 2 : 3,
    title: playerResponse?.videoDetails?.title || videoId,
    duration: playerResponse?.videoDetails?.lengthSeconds || "",
    subtitles: captionTracks.filter((track) => track.trackType === "youtube"),
    subtitlesAutoTrans: captionTracks.filter((track) => track.trackType === "youtube_auto"),
    source: "YoutubeDirect",
  };
}

async function getSubtitleInfoByVideoId(videoId) {
  try {
    const downsubInfo = await getDownsubInfoByVideoId(videoId);
    return { provider: "downsub", info: downsubInfo };
  } catch (error) {
    const youtubeInfo = await getYoutubeCaptionInfoByVideoId(videoId);
    if (
      (Array.isArray(youtubeInfo.subtitles) && youtubeInfo.subtitles.length > 0) ||
      (Array.isArray(youtubeInfo.subtitlesAutoTrans) && youtubeInfo.subtitlesAutoTrans.length > 0)
    ) {
      return { provider: "youtube", info: youtubeInfo, fallbackReason: error.message };
    }
    throw error;
  }
}

async function getSubtitleInfoByUrl(videoUrl) {
  const videoId = extractYoutubeId(videoUrl);
  if (!videoId) {
    throw new Error(`Could not extract YouTube video ID from ${videoUrl}`);
  }
  return getSubtitleInfoByVideoId(videoId);
}

function parseVttToPlainText(vttText) {
  const lines = vttText
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => line !== "WEBVTT")
    .filter((line) => !/^\d+$/.test(line))
    .filter((line) => !/^\d{2}:\d{2}(?::\d{2})?\.\d{3}\s+-->\s+\d{2}:\d{2}(?::\d{2})?\.\d{3}/.test(line))
    .filter((line) => !/^Kind:/.test(line))
    .filter((line) => !/^Language:/.test(line));

  const output = [];
  let previous = "";
  for (const line of lines) {
    const cleaned = line.replace(/<[^>]+>/g, "").trim();
    if (!cleaned || cleaned === previous) {
      continue;
    }
    output.push(cleaned);
    previous = cleaned;
  }
  return output.join("\n");
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function parseXmlTranscriptToPlainText(xmlText) {
  const matches = [...xmlText.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)];
  const output = [];
  let previous = "";

  for (const match of matches) {
    const cleaned = decodeHtmlEntities(match[1])
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();

    if (!cleaned || cleaned === previous) {
      continue;
    }

    output.push(cleaned);
    previous = cleaned;
  }

  return output.join("\n");
}

async function fetchYoutubeTranscript(track) {
  const separator = track.baseUrl.includes("&") ? "&" : "?";
  const attempts = [
    {
      url: `${track.baseUrl}${separator}fmt=vtt`,
      parser: parseVttToPlainText,
    },
    {
      url: track.baseUrl,
      parser: parseXmlTranscriptToPlainText,
    },
  ];

  let lastError = null;
  for (const attempt of attempts) {
    try {
      const raw = await fetchText(attempt.url);
      const parsed = attempt.parser(raw);
      if (parsed) {
        return parsed;
      }
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error(`Unable to fetch YouTube transcript for track ${track.code}`);
}

async function buildVideoRecord(originalUrl, outDir, preferredLangs, options = {}) {
  const videoId = extractYoutubeId(originalUrl);
  if (!videoId) {
    throw new Error(`Could not extract YouTube video ID from ${originalUrl}`);
  }

  const subtitleInfo = options.subtitleInfo || (await getSubtitleInfoByVideoId(videoId));
  const provider = subtitleInfo.provider || "downsub";
  const info = subtitleInfo.info || subtitleInfo;
  const track = pickSubtitleTrack(info, preferredLangs);
  if (!track) {
    throw new Error(`No downloadable subtitle track found for ${originalUrl}`);
  }

  const safeTitle = sanitizeFilename(info.title || videoId) || videoId;
  const transcript =
    provider === "youtube"
      ? await fetchYoutubeTranscript(track)
      : await fetchText(`https://subtitle.downsub.com/txt/${track.url}/?title=${encodeURIComponent(safeTitle)}`);

  const slug = slugify(`${safeTitle}-${track.code}`);
  const transcriptPath = path.join(outDir, "transcripts", `${slug}.txt`);
  fs.writeFileSync(transcriptPath, transcript, "utf8");

  return {
    originalUrl,
    videoId,
    title: info.title || videoId,
    duration: info.duration || "",
    selectedTrack: {
      name: track.name,
      code: track.code,
      trackType: track.trackType,
    },
    subtitleProvider: provider,
    transcriptPath,
    transcript,
    downsubInfo: info,
  };
}

module.exports = {
  fetchText,
  fetchJson,
  sleep,
  extractYoutubeId,
  encodeForDownsub,
  sanitizeFilename,
  slugify,
  pickSubtitleTrack,
  getDownsubInfoByVideoId,
  getDownsubInfoByUrl,
  getYoutubeCaptionInfoByVideoId,
  getSubtitleInfoByVideoId,
  getSubtitleInfoByUrl,
  buildVideoRecord,
};

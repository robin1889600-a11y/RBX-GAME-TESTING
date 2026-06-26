#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { buildVideoRecord, getSubtitleInfoByUrl, sleep } = require("../lib/downsub");
const { buildReportFromVideos, renderMarkdownReport, splitIntoSentences } = require("../lib/report");
const { loadJsonConfig, mergeDeep } = require("../lib/config");
const { searchAndRankVideos, normalizeText } = require("../lib/youtube-search");

function parseArgs(argv) {
  const defaults = {
    outDir: path.resolve(process.cwd(), "game"),
    preferredLangs: ["en", "en-US", "en-GB", "zh-Hans", "zh-CN", "zh-Hant", "zh-TW"],
    maxCandidates: 40,
    maxVideos: 4,
    subtitleCheckTop: 12,
  };
  const cliArgs = {};

  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (current === "--config") {
      cliArgs.config = argv[index + 1];
      index += 1;
    } else if (current === "--game-name") {
      cliArgs.gameName = argv[index + 1];
      index += 1;
    } else if (current === "--out-dir") {
      cliArgs.outDir = argv[index + 1];
      index += 1;
    } else if (current === "--lang") {
      cliArgs.preferredLangs = argv[index + 1].split(",").map((item) => item.trim()).filter(Boolean);
      index += 1;
    } else if (current === "--max-candidates") {
      cliArgs.maxCandidates = Number(argv[index + 1]);
      index += 1;
    } else if (current === "--max-videos") {
      cliArgs.maxVideos = Number(argv[index + 1]);
      index += 1;
    } else if (current === "--subtitle-check-top") {
      cliArgs.subtitleCheckTop = Number(argv[index + 1]);
      index += 1;
    } else if (current === "--help" || current === "-h") {
      cliArgs.help = true;
    } else if (!cliArgs.gameName) {
      cliArgs.gameName = current;
    }
  }

  let args = { ...defaults };
  if (cliArgs.config) {
    const fileConfig = loadJsonConfig(cliArgs.config);
    const normalizedConfig = {
      outDir: fileConfig.gameSearch?.outDir,
      preferredLangs: fileConfig.preferredLangs,
      maxCandidates: fileConfig.gameSearch?.maxCandidates,
      maxVideos: fileConfig.gameSearch?.maxVideos,
      subtitleCheckTop: fileConfig.gameSearch?.subtitleCheckTop,
    };
    args = mergeDeep(args, normalizedConfig);
  }
  args = mergeDeep(args, cliArgs);

  if (args.outDir) {
    args.outDir = path.resolve(process.cwd(), args.outDir);
  }

  return args;
}

function printHelp() {
  console.log(
    [
      "Usage:",
      "  node tools/game-search-report.js --game-name \"Anime Expeditions\"",
      "",
      "Options:",
      "  --config <file>             Optional JSON config file",
      "  --max-candidates <number>   Candidate videos kept after search dedupe, default 40",
      "  --max-videos <number>       Final selected videos used for report, default 4",
      "  --subtitle-check-top <n>    Number of ranked videos to probe with DownSub, default 12",
      "  --lang <list>               Preferred subtitle languages, comma separated",
      "  --out-dir <dir>             Output root, default game",
    ].join("\n")
  );
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function collectCachedTranscripts(gameRootDir) {
  const cache = new Map();
  if (!fs.existsSync(gameRootDir)) {
    return cache;
  }

  const stack = [gameRootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }

      if (entry.isFile() && entry.name === "report.json") {
        try {
          const report = JSON.parse(fs.readFileSync(fullPath, "utf8"));
          for (const video of report.videos || []) {
            if (video.videoId && video.transcriptPath && fs.existsSync(video.transcriptPath)) {
              cache.set(video.videoId, video.transcriptPath);
            }
          }
        } catch {
          // Ignore malformed historical batches.
        }
      }
    }
  }

  return cache;
}

function gameNameMatchesText(gameName, text) {
  const normalizedGameName = normalizeText(gameName);
  const normalizedText = normalizeText(text);
  if (!normalizedGameName || !normalizedText) {
    return false;
  }
  if (normalizedText.includes(normalizedGameName)) {
    return true;
  }
  const tokens = normalizedGameName.split(" ").filter((token) => token.length > 2);
  const matched = tokens.filter((token) => normalizedText.includes(token)).length;
  return matched >= Math.min(2, tokens.length);
}

function computeSubtitleRelevance(gameName, title, transcript) {
  const sentences = splitIntoSentences(`${title}\n${transcript}`);
  const titleScore = gameNameMatchesText(gameName, title) ? 20 : 0;
  const transcriptHitCount = sentences.filter((sentence) => gameNameMatchesText(gameName, sentence)).length;
  const themeWords = ["afk", "idle", "farm", "update", "release", "guide", "beginner", "unit", "summon"];
  const themeHits = sentences.filter((sentence) =>
    themeWords.some((keyword) => sentence.toLowerCase().includes(keyword))
  ).length;

  const score = titleScore + Math.min(30, transcriptHitCount * 8) + Math.min(15, themeHits * 3);
  const reasons = [];
  if (titleScore > 0) {
    reasons.push("title matches game name");
  }
  if (transcriptHitCount > 0) {
    reasons.push("transcript mentions game name");
  }
  if (themeHits > 0) {
    reasons.push("transcript contains gameplay keywords");
  }

  return { score, reasons, transcriptHitCount, themeHits };
}

function shouldRejectBySubtitleRelevance(gameName, candidate, subtitleRelevance) {
  if (subtitleRelevance.transcriptHitCount === 0) {
    return "transcript does not mention target game";
  }

  if (subtitleRelevance.score < 20) {
    return "transcript relevance too low";
  }

  if (!gameNameMatchesText(gameName, candidate.title) && subtitleRelevance.transcriptHitCount < 2) {
    return "generic title with weak transcript confirmation";
  }

  return null;
}

function summarizeSelection(rankedCandidates) {
  const summary = {
    total: rankedCandidates.length,
    selected: 0,
    rejected: 0,
    rejectedByStage: {
      search: 0,
      subtitle_probe: 0,
      transcript_relevance: 0,
      ranking_cutoff: 0,
      download: 0,
    },
  };

  for (const item of rankedCandidates) {
    if (item.selected) {
      summary.selected += 1;
      continue;
    }

    summary.rejected += 1;
    const stage = item.rejectionStage || "download";
    if (summary.rejectedByStage[stage] !== undefined) {
      summary.rejectedByStage[stage] += 1;
    }
  }

  return summary;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.gameName) {
    printHelp();
    process.exitCode = args.help ? 0 : 1;
    return;
  }

  const gameRootDir = path.join(args.outDir, args.gameName);
  ensureDir(gameRootDir);
  const transcriptCache = collectCachedTranscripts(gameRootDir);

  const now = new Date();
  const batchName = `batch-${now.toISOString().replace(/[:.]/g, "-")}`;
  const batchDir = path.join(gameRootDir, batchName);
  ensureDir(batchDir);
  ensureDir(path.join(batchDir, "transcripts"));

  console.log(`Searching YouTube for: ${args.gameName}`);
  const searchResult = await searchAndRankVideos(args.gameName, {
    maxCandidates: args.maxCandidates,
    maxPerQuery: 6,
  });

  fs.writeFileSync(
    path.join(batchDir, "search-results.json"),
    JSON.stringify(
      {
        queries: searchResult.queries,
        rawCandidates: searchResult.rawCandidates,
        scoredCandidates: searchResult.scoredCandidates,
      },
      null,
      2
    ),
    "utf8"
  );

  const subtitleProbeInput = searchResult.rankedCandidates.slice(0, args.subtitleCheckTop);
  const rankedWithSubtitles = [];

  for (const candidate of subtitleProbeInput) {
    console.log(`Checking subtitles: ${candidate.title}`);
    try {
      const subtitleInfo = await getSubtitleInfoByUrl(candidate.url);
      const info = subtitleInfo.info;
      const hasUsableSubtitle =
        (Array.isArray(info.subtitles) && info.subtitles.length > 0) ||
        (Array.isArray(info.subtitlesAutoTrans) && info.subtitlesAutoTrans.length > 0);

      if (!hasUsableSubtitle) {
        rankedWithSubtitles.push({
          ...candidate,
          subtitleScore: -100,
          subtitleReasons: ["no usable subtitle tracks"],
          rejectionStage: "subtitle_probe",
          selected: false,
        });
        continue;
      }

      rankedWithSubtitles.push({
        ...candidate,
        subtitleInfo,
        subtitleScore: Array.isArray(info.subtitles) && info.subtitles.length > 0 ? 20 : 10,
        subtitleReasons: [`subtitle metadata available via ${subtitleInfo.provider}`],
        rejectionStage: null,
        selected: false,
      });
    } catch (error) {
      rankedWithSubtitles.push({
        ...candidate,
        subtitleScore: -100,
        subtitleReasons: [error.message],
        rejectionStage: "subtitle_probe",
        selected: false,
      });
    }

    await sleep(800);
  }

  const subtitleQualified = rankedWithSubtitles
    .filter((item) => item.subtitleScore > 0)
    .sort((left, right) => right.score + right.subtitleScore - (left.score + left.subtitleScore));

  const videoRecords = [];
  const rankedFinal = [...rankedWithSubtitles.filter((item) => item.subtitleScore <= 0)];

  for (const candidate of searchResult.scoredCandidates.filter((item) => item.rejectReasons.length > 0)) {
    rankedFinal.push({
      ...candidate,
      rejectionStage: "search",
      selected: false,
    });
  }

  for (const candidate of searchResult.rankedCandidates.slice(args.subtitleCheckTop)) {
    rankedFinal.push({
      ...candidate,
      rejectionStage: "ranking_cutoff",
      rejectReasons: [...candidate.rejectReasons, "not probed because candidate rank was below subtitle check cutoff"],
      selected: false,
    });
  }

  for (const candidate of subtitleQualified) {
    if (videoRecords.length >= args.maxVideos) {
      rankedFinal.push({
        ...candidate,
        rejectionStage: "ranking_cutoff",
        rejectReasons: [...candidate.rejectReasons, "not selected because final video quota was reached"],
        selected: false,
      });
      continue;
    }

    console.log(`Downloading transcript: ${candidate.title}`);
    try {
      let record;
      const cachedTranscriptPath = transcriptCache.get(candidate.videoId);

      if (cachedTranscriptPath && fs.existsSync(cachedTranscriptPath)) {
        const transcript = fs.readFileSync(cachedTranscriptPath, "utf8");
        const cachedCopyPath = path.join(
          batchDir,
          "transcripts",
          `${candidate.videoId}-cached.txt`
        );
        fs.writeFileSync(cachedCopyPath, transcript, "utf8");
        const info = candidate.subtitleInfo.info;
        const track = (info.subtitles && info.subtitles[0]) || (info.subtitlesAutoTrans && info.subtitlesAutoTrans[0]);
        record = {
          originalUrl: candidate.url,
          videoId: candidate.videoId,
          title: info.title || candidate.title,
          duration: info.duration || candidate.durationText || "",
          selectedTrack: track
            ? { name: track.name, code: track.code, trackType: track.trackType }
            : { name: "cached", code: "cached", trackType: "cached" },
          subtitleProvider: "cache",
          transcriptPath: cachedCopyPath,
          transcript,
          downsubInfo: info,
        };
      } else {
        record = await buildVideoRecord(candidate.url, batchDir, args.preferredLangs, {
          subtitleInfo: candidate.subtitleInfo,
        });
      }

      const subtitleRelevance = computeSubtitleRelevance(args.gameName, record.title, record.transcript);
      const subtitleRejectReason = shouldRejectBySubtitleRelevance(args.gameName, candidate, subtitleRelevance);
      if (subtitleRejectReason) {
        rankedFinal.push({
          ...candidate,
          subtitleRelevance,
          rejectionStage: "transcript_relevance",
          selected: false,
          rejectReasons: [...candidate.rejectReasons, subtitleRejectReason],
        });
        continue;
      }

      videoRecords.push(record);
      transcriptCache.set(record.videoId, record.transcriptPath);
      rankedFinal.push({
        ...candidate,
        subtitleRelevance,
        rejectionStage: null,
        selected: true,
      });
    } catch (error) {
      rankedFinal.push({
        ...candidate,
        rejectionStage: "download",
        selected: false,
        rejectReasons: [...candidate.rejectReasons, error.message],
      });
    }

    await sleep(800);
  }

  fs.writeFileSync(path.join(batchDir, "ranked-videos.json"), JSON.stringify(rankedFinal, null, 2), "utf8");
  fs.writeFileSync(
    path.join(batchDir, "selected-videos.txt"),
    videoRecords.map((item) => item.originalUrl).join("\n"),
    "utf8"
  );

  if (videoRecords.length === 0) {
    fs.writeFileSync(path.join(batchDir, "ranked-videos.json"), JSON.stringify(rankedFinal, null, 2), "utf8");
    throw new Error("No sufficiently relevant subtitle-backed videos were found for this game.");
  }

  const report = buildReportFromVideos(videoRecords, args.gameName);
  const markdown = renderMarkdownReport(report, videoRecords);
  const rankedManifest = rankedFinal.sort((left, right) => {
    if (left.selected !== right.selected) {
      return left.selected ? -1 : 1;
    }
    return (right.score || 0) - (left.score || 0);
  });
  const manifest = {
    schemaVersion: report.schemaVersion,
    createdAt: now.toISOString(),
    gameName: args.gameName,
    queries: searchResult.queries,
    candidateSummary: summarizeSelection(rankedManifest),
    report,
    videos: videoRecords.map((video) => ({
      originalUrl: video.originalUrl,
      videoId: video.videoId,
      title: video.title,
      duration: video.duration,
      selectedTrack: video.selectedTrack,
      subtitleProvider: video.subtitleProvider,
      transcriptPath: video.transcriptPath,
    })),
  };

  fs.writeFileSync(path.join(batchDir, "report.md"), markdown, "utf8");
  fs.writeFileSync(path.join(batchDir, "report.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(batchDir, "all-transcripts.txt"), report.combinedText, "utf8");
  fs.writeFileSync(path.join(batchDir, "ranked-videos.json"), JSON.stringify(rankedManifest, null, 2), "utf8");

  console.log(`\nReport generated: ${path.join(batchDir, "report.md")}`);
  console.log(`Ranked candidates: ${path.join(batchDir, "ranked-videos.json")}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs,
  collectCachedTranscripts,
  gameNameMatchesText,
  computeSubtitleRelevance,
  shouldRejectBySubtitleRelevance,
  main,
};

#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { buildVideoRecord } = require("../lib/downsub");
const { loadJsonConfig, mergeDeep } = require("../lib/config");
const { buildReportFromVideos, renderMarkdownReport } = require("../lib/report");

const OUTPUT_ROOT = path.resolve(process.cwd(), "output");

function parseArgs(argv) {
  const defaults = {
    urls: [],
    outDir: OUTPUT_ROOT,
    preferredLangs: ["en", "en-US", "en-GB", "zh-Hans", "zh-CN", "zh-Hant", "zh-TW"],
  };
  const cliArgs = {
    urls: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index];
    if (current === "--config") {
      cliArgs.config = argv[index + 1];
      index += 1;
    } else if (current === "--file") {
      cliArgs.file = argv[index + 1];
      index += 1;
    } else if (current === "--url") {
      cliArgs.urls.push(argv[index + 1]);
      index += 1;
    } else if (current === "--out-dir") {
      cliArgs.outDir = argv[index + 1];
      index += 1;
    } else if (current === "--game-name") {
      cliArgs.gameName = argv[index + 1];
      index += 1;
    } else if (current === "--lang") {
      cliArgs.preferredLangs = argv[index + 1].split(",").map((item) => item.trim()).filter(Boolean);
      index += 1;
    } else if (current === "--help" || current === "-h") {
      cliArgs.help = true;
    } else {
      cliArgs.urls.push(current);
    }
  }

  let args = { ...defaults };
  if (cliArgs.config) {
    const fileConfig = loadJsonConfig(cliArgs.config);
    const normalizedConfig = {
      outDir: fileConfig.urlReport?.outDir,
      preferredLangs: fileConfig.preferredLangs,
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
      "  node tools/downsub-report.js --file urls.txt",
      "  node tools/downsub-report.js <youtube-url-1> <youtube-url-2> ...",
      "",
      "Options:",
      "  --config <file>       Optional JSON config file",
      "  --game-name <name>    Override inferred game name",
      "  --lang <list>         Preferred subtitle languages, comma separated",
      "  --out-dir <dir>       Output root, default output",
    ].join("\n")
  );
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function readUrlsFromFile(filePath) {
  const content = fs.readFileSync(path.resolve(process.cwd(), filePath), "utf8");
  return content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const urls = [...args.urls, ...(args.file ? readUrlsFromFile(args.file) : [])].filter(Boolean);
  if (urls.length === 0) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  ensureDir(args.outDir);

  const now = new Date();
  const batchName = `batch-${now.toISOString().replace(/[:.]/g, "-")}`;
  const batchDir = path.join(args.outDir, batchName);
  ensureDir(batchDir);
  ensureDir(path.join(batchDir, "transcripts"));

  const videos = [];
  for (const url of urls) {
    console.log(`Processing video: ${url}`);
    const record = await buildVideoRecord(url, batchDir, args.preferredLangs);
    videos.push(record);
  }

  const report = buildReportFromVideos(videos, args.gameName);
  const markdown = renderMarkdownReport(report, videos);
  const manifest = {
    schemaVersion: report.schemaVersion,
    createdAt: now.toISOString(),
    inputUrls: urls,
    report,
    videos: videos.map((video) => ({
      originalUrl: video.originalUrl,
      videoId: video.videoId,
      title: video.title,
      duration: video.duration,
      selectedTrack: video.selectedTrack,
      transcriptPath: video.transcriptPath,
      subtitleProvider: video.subtitleProvider,
    })),
  };

  fs.writeFileSync(path.join(batchDir, "report.md"), markdown, "utf8");
  fs.writeFileSync(path.join(batchDir, "report.json"), JSON.stringify(manifest, null, 2), "utf8");
  fs.writeFileSync(path.join(batchDir, "all-transcripts.txt"), report.combinedText, "utf8");

  console.log(`\nReport generated: ${path.join(batchDir, "report.md")}`);
  console.log(`Structured data: ${path.join(batchDir, "report.json")}`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});

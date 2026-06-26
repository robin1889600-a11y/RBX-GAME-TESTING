function splitIntoSentences(text) {
  return (text || "")
    .replace(/\r/g, "")
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?。！？])\s+/))
    .map((item) => item.trim())
    .filter((item) => item.length >= 12);
}

function normalizeSentence(text) {
  return (text || "").toLowerCase();
}

function dedupeList(items) {
  return [...new Set(items.filter(Boolean))];
}

function collectEvidence(sentences, keywords, limit = 5) {
  const matched = [];
  for (const sentence of sentences) {
    const normalized = normalizeSentence(sentence);
    if (keywords.some((keyword) => normalized.includes(keyword))) {
      matched.push(sentence);
      if (matched.length >= limit) {
        break;
      }
    }
  }
  return matched;
}

function filterEvidence(sentences, options = {}) {
  const minLength = options.minLength ?? 20;
  const blockedPatterns = options.blockedPatterns || [];
  return sentences.filter((sentence) => {
    if (!sentence || sentence.length < minLength) {
      return false;
    }
    const normalized = normalizeSentence(sentence);
    return !blockedPatterns.some((pattern) => pattern.test(normalized));
  });
}

function countEvidence(sentences, keywords) {
  return sentences.filter((sentence) => {
    const normalized = normalizeSentence(sentence);
    return keywords.some((keyword) => normalized.includes(keyword));
  }).length;
}

function pickConfidence(score) {
  if (score >= 3) {
    return "high";
  }
  if (score >= 1) {
    return "medium";
  }
  return "low";
}

function inferStatus(text, sentences) {
  const normalized = normalizeSentence(text);
  const betaSignals = [
    "beta",
    "cbt",
    "closed beta",
    "open beta",
    "playtest",
    "testing",
    "test server",
    "soft launch",
    "early access",
    "coming soon",
    "pre-register",
    "pre register",
    "upcoming",
    "sneak",
    "unreleased",
    "releasing soon",
    "release soon",
  ];
  const releasedSignals = [
    "out now",
    "available now",
    "released",
    "launch today",
    "now live",
    "official release",
    "global launch",
    "play now",
    "the game is out",
    "game drops today",
  ];

  const betaHits = betaSignals.filter((signal) => normalized.includes(signal)).length;
  const releaseHits = releasedSignals.filter((signal) => normalized.includes(signal)).length;
  const evidence = collectEvidence(sentences, [...betaSignals, ...releasedSignals], 6);

  let value = "待确认";
  if (betaHits > 0 && betaHits >= releaseHits) {
    value = "内测中";
  } else if (releaseHits > betaHits) {
    value = "已发布";
  }

  return {
    value,
    confidence: pickConfidence(Math.max(betaHits, releaseHits)),
    evidence,
    betaHits,
    releaseHits,
  };
}

function inferLaunchTime(sentences) {
  const datePattern =
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,\s+\d{4})?|\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b|\b\d{1,2}[-/]\d{1,2}[-/]\d{4}\b|\b(?:20\d{2})\b/gi;
  const releaseWords = /(release|launch|beta|open|available|coming soon|upcoming|early access|上线|公测|内测)/i;

  for (const sentence of sentences) {
    if (!releaseWords.test(sentence)) {
      continue;
    }
    const matched = sentence.match(datePattern);
    if (matched && matched.length > 0) {
      return {
        value: matched[0],
        confidence: "medium",
        evidence: [sentence],
      };
    }
  }

  return {
    value: "未提及",
    confidence: "low",
    evidence: [],
  };
}

function buildGameplayCategories() {
  return [
    {
      tag: "tower-defense",
      label: "Roblox动漫塔防",
      keywords: ["tower defense", "anime tower defense", "td", "wave", "placement"],
    },
    {
      tag: "summon-gacha",
      label: "召唤抽卡与单位收集",
      keywords: ["summon", "banner", "unit", "mythic", "secret", "legendary", "gacha"],
    },
    {
      tag: "progression",
      label: "进化、特性与装备养成",
      keywords: ["upgrade", "trait", "evolve", "equipment", "stat", "passive", "crafting"],
    },
    {
      tag: "story-raid",
      label: "剧情关卡、Raid与挑战玩法",
      keywords: ["raid", "story", "challenge", "tournament", "legend stage", "quest"],
    },
    {
      tag: "social-event",
      label: "活动、公会和长期运营内容",
      keywords: ["guild", "event", "calendar", "weekend", "battle pass", "leaderboard"],
    },
    {
      tag: "afk-idle",
      label: "在线挂机与资源农场",
      keywords: ["afk", "farm", "idle", "afk chamber", "afk area"],
    },
  ];
}

function inferGameplay(sentences) {
  const categories = buildGameplayCategories();
  const matchedCategories = categories
    .map((category) => ({
      ...category,
      evidence: collectEvidence(sentences, category.keywords, 2),
      hits: countEvidence(sentences, category.keywords),
    }))
    .filter((category) => category.hits > 0);

  if (matchedCategories.length === 0) {
    return {
      summary: "字幕里没有足够清晰的玩法描述，建议结合视频画面复核。",
      tags: [],
      confidence: "low",
      evidence: [],
    };
  }

  const tags = matchedCategories.map((category) => category.tag);
  const evidence = filterEvidence(
    dedupeList(matchedCategories.flatMap((category) => category.evidence)),
    {
      minLength: 24,
      blockedPatterns: [
        /\bare used to summon\b/,
        /\byou can view the stats\b/,
        /\bas my starter unit\b/,
        /\bthe units look and feel\b/,
        /\blet'?s see all the raid\b/,
      ],
    }
  ).slice(0, 8);
  const totalHits = matchedCategories.reduce((sum, category) => sum + category.hits, 0);

  const hasTowerDefense = tags.includes("tower-defense");
  const hasSummon = tags.includes("summon-gacha");
  const hasProgression = tags.includes("progression");
  const hasStoryRaid = tags.includes("story-raid");
  const hasSocialEvent = tags.includes("social-event");
  const hasAfk = tags.includes("afk-idle");

  const parts = [];
  if (hasTowerDefense) {
    parts.push("从字幕看，这款游戏核心仍是 Roblox 动漫塔防路线，围绕上阵单位、布阵守线和关卡推进展开。");
  }
  if (hasSummon || hasProgression) {
    parts.push("养成层面不只是抽卡拿角色，还覆盖进化、特性、装备、属性重洗等长期培养内容，阵容深度比较足。");
  }
  if (hasStoryRaid) {
    parts.push("玩法结构上同时包含剧情关卡、Raid、挑战和单位试炼，既有推图节奏，也有中后期刷材料与打高难内容。");
  }
  if (hasSocialEvent || hasAfk) {
    parts.push("另外还能看到活动、公会、排行榜、AFK 区与资源奖励设计，整体更像偏长线运营、需要持续养号和刷资源的塔防项目。");
  }

  let summary = parts.join("");
  if (summary.length < 100) {
    summary += "整体观感不是单一闯关，而是把抽卡、养成、活动和挂机收益都接进同一套长期循环里。";
  }
  if (summary.length > 150) {
    summary = summary.slice(0, 150);
  }

  return {
    summary,
    tags,
    confidence: pickConfidence(Math.min(3, Math.ceil(totalHits / 3))),
    evidence,
  };
}

function inferAfk(sentences) {
  const onlineKeywords = [
    "afk area",
    "afk chamber",
    "afk rewards",
    "faster afk times",
    "afk",
    "idle",
  ];
  const weakOnlineKeywords = ["farm unit"];
  const offlineKeywords = ["offline rewards", "offline", "away rewards"];
  const onlineEvidence = collectEvidence(sentences, onlineKeywords, 5);
  const weakOnlineEvidence = collectEvidence(sentences, weakOnlineKeywords, 2)
    .filter((sentence) => onlineEvidence.length === 0);
  const offlineEvidence = collectEvidence(sentences, offlineKeywords, 4);

  let mode = "unknown";
  let confidence = "low";
  let conclusion = "字幕没有给出足够清晰的 AFK 收益信息。";

  if (onlineEvidence.length > 0 && offlineEvidence.length > 0) {
    mode = "online-and-offline";
    confidence = "high";
    conclusion =
      "字幕同时提到在线 AFK 和离线收益，但当前证据更集中在 AFK 区、AFK 奖励和 AFK 加速上，说明在线挂机收益至少是明确存在且更值得重点关注；离线收益存在，但未看到足够信息证明它高于在线收益。";
  } else if (onlineEvidence.length > 0) {
    mode = "online-only-confirmed";
    confidence = "high";
    conclusion =
      "字幕明确提到 AFK 区、AFK 奖励或 AFK 加速时间，能确认这款游戏存在在线挂机收益；当前没有看到同等强度的离线收益证据，因此现阶段应优先把在线 AFK 视为主要收益来源。";
  } else if (weakOnlineEvidence.length > 0) {
    mode = "online-weak-signal";
    confidence = "medium";
    conclusion =
      "字幕里出现了和挂机资源相关的弱线索，但还没有像 AFK 区、AFK 奖励这类强证据，因此暂时只能判断可能存在在线挂机收益，不能把它当成强结论。";
  } else if (offlineEvidence.length > 0) {
    mode = "offline-only-confirmed";
    confidence = "medium";
    conclusion =
      "字幕提到了离线收益，但没有找到足够明确的在线 AFK 区或挂机奖励描述，因此暂时只能确认离线收益存在，无法判断在线挂机是否更高。";
  }

  return {
    mode,
    confidence,
    onlineEvidence,
    weakOnlineEvidence,
    offlineEvidence,
    conclusion,
    evidence: dedupeList([...onlineEvidence, ...weakOnlineEvidence, ...offlineEvidence]).slice(0, 6),
  };
}

function inferUgPhone(sentences, afk) {
  const automationCandidates = collectEvidence(
    sentences,
    ["auto clicker", "autoclick", "auto-clicker", "macro", "tap"],
    8
  );
  const afkContextWords = ["afk", "idle", "farm", "overnight", "chamber", "rewards", "offline"];
  const uiContextWords = ["summon", "banner", "trait", "roll", "reroll", "stat", "inventory", "filter", "pity"];

  const afkContextEvidence = automationCandidates.filter((sentence) =>
    afkContextWords.some((keyword) => normalizeSentence(sentence).includes(keyword))
  );
  const uiContextEvidence = automationCandidates.filter((sentence) =>
    uiContextWords.some((keyword) => normalizeSentence(sentence).includes(keyword))
  );
  const actionableAutomationEvidence = automationCandidates.filter(
    (sentence) => !uiContextEvidence.includes(sentence) || afkContextEvidence.includes(sentence)
  );
  const noClickerEvidence = actionableAutomationEvidence.filter((sentence) =>
    /don't need|do not need|no need|without|不用|不需要/i.test(sentence)
  );

  if (afk.onlineEvidence.length > 0 && noClickerEvidence.length > 0) {
    return {
      mode: "自动在线挂机即可",
      confidence: "high",
      conclusion: "从字幕看，这款游戏更像是有原生在线 AFK 机制，自动在线挂机即可，不必依赖额外连点器。",
      evidence: noClickerEvidence.slice(0, 2),
    };
  }

  if (afk.onlineEvidence.length > 0 && actionableAutomationEvidence.length === 0) {
    return {
      mode: "自动在线挂机即可",
      confidence: "medium",
      conclusion: "字幕已确认存在在线 AFK 区或挂机收益，当前没有看到必须依赖连点器的证据，优先判断为自动在线挂机即可。",
      evidence: afk.onlineEvidence.slice(0, 2),
    };
  }

  if (actionableAutomationEvidence.length > 0) {
    return {
      mode: "需要连点器或额外操作辅助",
      confidence: "medium",
      conclusion: "字幕出现了连点器或额外点击相关线索，说明即便能挂机，也更像需要额外辅助操作，而不是纯原生 AFK。",
      evidence: actionableAutomationEvidence.slice(0, 3),
    };
  }

  if (automationCandidates.length > 0 && uiContextEvidence.length > 0) {
    return {
      mode: "暂时无法判断",
      confidence: "low",
      conclusion: "字幕虽然提到了自动点击或自动操作，但语境更像抽卡、洗词条或界面操作，不足以证明挂机本身需要连点器。",
      evidence: uiContextEvidence.slice(0, 3),
    };
  }

  return {
    mode: "暂时无法判断",
    confidence: "low",
    conclusion: "字幕没有提供足够信息判断 UgPhone 上是原生自动挂机，还是需要连点器辅助。",
    evidence: [],
  };
}

function inferGameName(videos, overrideName) {
  if (overrideName) {
    return overrideName;
  }

  const titles = videos.map((item) => item.title || "").filter(Boolean);
  if (titles.length === 0) {
    return "待确认";
  }

  const cleanedTitles = titles.map((title) =>
    title
      .replace(/\[[^\]]+\]/g, " ")
      .replace(/\([^)]+\)/g, " ")
      .replace(/\b(gameplay|guide|review|best|new|update|official|release|beta|afk|early)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
  );

  const first = cleanedTitles[0];
  if (cleanedTitles.every((title) => title.toLowerCase() === first.toLowerCase())) {
    return first;
  }

  const commonTokens = first
    .split(/\s+/)
    .filter((token) => token.length > 2)
    .filter((token) => cleanedTitles.every((title) => title.toLowerCase().includes(token.toLowerCase())));

  if (commonTokens.length > 0) {
    return commonTokens.join(" ");
  }

  return cleanedTitles[0];
}

function renderMarkdownReport(report, videos) {
  const lines = [
    "# 游戏测试报告",
    "",
    `- 游戏名称：${report.gameName}`,
    `- 游戏状态：${report.status.value}`,
    `- 上线时间：${report.launchTime.value}`,
    `- 游戏玩法：${report.gameplay.summary}`,
    `- 在线AFK收益：${report.afk.conclusion}`,
    `- UgPhone挂机方式：${report.ugphone.conclusion}`,
    "",
    "## 结构化判断",
    `- 状态置信度：${report.status.confidence}`,
    `- 参考视频数：${videos.length}`,
    `- 玩法标签：${report.gameplay.tags.length > 0 ? report.gameplay.tags.join(", ") : "无"}`,
    `- AFK模式：${report.afk.mode}`,
    `- UgPhone方式：${report.ugphone.mode}`,
    "",
    "## 证据摘录",
  ];

  const evidenceGroups = [
    ["状态", report.status.evidence],
    ["玩法", report.gameplay.evidence],
    ["在线AFK/离线收益", report.afk.evidence],
    ["UgPhone", report.ugphone.evidence],
  ];

  for (const [label, items] of evidenceGroups) {
    if (!items || items.length === 0) {
      continue;
    }

    lines.push(`### ${label}`);
    for (const item of items) {
      lines.push(`- ${item}`);
    }
    lines.push("");
  }

  lines.push("## 视频来源");
  for (const video of videos) {
    lines.push(`- ${video.title} | ${video.originalUrl}`);
  }

  lines.push("");
  lines.push("## 说明");
  lines.push("- 这是一份基于字幕文本自动生成的报告草稿。");
  lines.push("- 如果视频主要依赖画面展示而不是口播，状态、上线时间、收益对比和挂机方式仍建议人工复核。");

  return lines.join("\n");
}

function buildReportFromVideos(videos, overrideGameName) {
  const combinedText = videos.map((video) => `${video.title}\n${video.transcript}`).join("\n\n");
  const sentences = splitIntoSentences(combinedText);
  const gameName = inferGameName(videos, overrideGameName);
  const status = inferStatus(combinedText, sentences);
  const launchTime = inferLaunchTime(sentences);
  const gameplay = inferGameplay(sentences);
  const afk = inferAfk(sentences);
  const ugphone = inferUgPhone(sentences, afk);

  return {
    schemaVersion: "2.1",
    gameName,
    status,
    launchTime,
    gameplay,
    afk,
    ugphone,
    summary: {
      gameName,
      status: status.value,
      launchTime: launchTime.value,
      gameplay: gameplay.summary,
      afk: afk.conclusion,
      ugphone: ugphone.conclusion,
    },
    combinedText,
  };
}

function renderMarkdownReport(report, videos) {
  const lines = [
    "# 游戏测试报告",
    "",
    `- 游戏名称：${report.gameName}`,
    `- 游戏状态：${report.status.value}`,
    `- 上线时间：${report.launchTime.value}`,
    `- 游戏玩法：${report.gameplay.summary}`,
    `- 在线AFK收益：${report.afk.conclusion}`,
    `- UgPhone挂机方式：${report.ugphone.conclusion}`,
    "",
    "## 结构化判断",
    `- 状态置信度：${report.status.confidence}`,
    `- 参考视频数：${videos.length}`,
    `- 玩法标签：${report.gameplay.tags.length > 0 ? report.gameplay.tags.join(", ") : "无"}`,
    `- AFK模式：${report.afk.mode}`,
    `- UgPhone方式：${report.ugphone.mode}`,
    "",
    "## 视频来源",
  ];

  for (const video of videos) {
    lines.push(`- ${video.title} | ${video.originalUrl}`);
  }

  lines.push("");
  lines.push("## 说明");
  lines.push("- 这是一份基于字幕文本自动生成的报告草稿。");
  lines.push("- 如果视频主要依赖画面展示而不是口播，状态、上线时间、收益对比和挂机方式仍建议人工复核。");

  return lines.join("\n");
}

module.exports = {
  splitIntoSentences,
  collectEvidence,
  inferStatus,
  inferLaunchTime,
  inferGameplay,
  inferAfk,
  inferUgPhone,
  inferGameName,
  renderMarkdownReport,
  buildReportFromVideos,
};

import "dotenv/config";
import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { GoogleGenAI } from "@google/genai";

const GEMINI_MODELS = ["gemini-helium", "gemini-3.5-flash-lite"] as const;
const ALLOWED_DIFFICULTIES = new Set(["Easy", "Medium", "Hard"]);

let cachedAi: GoogleGenAI | null = null;
let cachedApiKey: string | undefined;
const modelCooldowns = new Map<string, { until: number; message: string }>();

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }
  if (!cachedAi || cachedApiKey !== apiKey) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    cachedApiKey = apiKey;
    modelCooldowns.clear();
  }
  return cachedAi;
}

function getAvailableModels(now = Date.now()): string[] {
  return GEMINI_MODELS.filter((model) => {
    const cooldown = modelCooldowns.get(model);
    if (!cooldown) return true;
    if (now >= cooldown.until) {
      modelCooldowns.delete(model);
      return true;
    }
    return false;
  });
}

function getSoonestCooldownMessage(): string {
  let soonest: { until: number; message: string } | null = null;
  for (const entry of modelCooldowns.values()) {
    if (!soonest || entry.until < soonest.until) {
      soonest = entry;
    }
  }
  return (
    soonest?.message ||
    "Daily Gemini API quota reached on the Free Tier. Please try again later, or select a billing-enabled API key in Settings > Secrets to increase your quota."
  );
}

function getErrorStatus(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null) {
    const err = error as { status?: number; statusCode?: number };
    if (typeof err.status === "number") return err.status;
    if (typeof err.statusCode === "number") return err.statusCode;
  }
  return undefined;
}

function extractRetryHint(rawMessage: string): string | null {
  const match = rawMessage.match(/retry in\s+([0-9hms.\s]+)/i);
  return match ? match[1].trim().replace(/\.$/, "") : null;
}

function parseRetryDurationMs(hint: string | null): number {
  if (!hint) return 60_000;
  let totalMs = 0;
  const hours = hint.match(/(\d+(?:\.\d+)?)h/i);
  const minutes = hint.match(/(\d+(?:\.\d+)?)m(?!s)/i);
  const seconds = hint.match(/(\d+(?:\.\d+)?)s/i);
  if (hours) totalMs += Number(hours[1]) * 3_600_000;
  if (minutes) totalMs += Number(minutes[1]) * 60_000;
  if (seconds) totalMs += Number(seconds[1]) * 1_000;
  if (totalMs <= 0) return 60_000;
  return Math.min(totalMs, 24 * 3_600_000);
}

function formatGeminiError(error: unknown): { status: number; message: string; retryAfterMs?: number } {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const statusCode = getErrorStatus(error);

  if (
    statusCode === 403 ||
    rawMessage.includes("PERMISSION_DENIED") ||
    rawMessage.includes("API_KEY_INVALID")
  ) {
    return {
      status: statusCode === 403 ? 403 : 400,
      message: "Gemini API key error. Please check your API key in the Settings > Secrets panel.",
    };
  }
  if (
    statusCode === 429 ||
    rawMessage.includes("RESOURCE_EXHAUSTED") ||
    rawMessage.includes("Rate limit exceeded") ||
    rawMessage.includes("too_many_requests")
  ) {
    const retryHint = extractRetryHint(rawMessage);
    const retryAfterMs = parseRetryDurationMs(retryHint);
    const isDailyLimit = /per day|daily/i.test(rawMessage);
    const retryPart = retryHint ? ` Please retry in ${retryHint}` : " Please try again later";
    const limitLabel = isDailyLimit
      ? "Daily Gemini API quota reached on the Free Tier."
      : "Gemini API rate limit reached.";
    return {
      status: 429,
      retryAfterMs,
      message: `${limitLabel}${retryPart}, or select a billing-enabled API key in Settings > Secrets to increase your quota.`,
    };
  }
  if (statusCode === 404 || rawMessage.includes("NOT_FOUND")) {
    return {
      status: 502,
      message: "Requested Gemini model is currently unavailable.",
    };
  }
  return {
    status: 502,
    message: "Failed to communicate with the Gemini API. Please try again.",
  };
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      const status = getErrorStatus(error);
      // Only retry transient upstream overload errors; never multiply 429 quota calls.
      const isTransient = status === 503;
      if (!isTransient || attempt >= maxRetries) {
        throw error;
      }
      const delayMs = 500 * Math.pow(2, attempt);
      attempt++;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

const DAILY_TRIVIA_TOPICS = [
  "british history",
  "american history",
  "london landmarks",
  "american geography",
  "british culture",
  "us presidents",
  "british royalty",
  "american inventions",
  "uk geography",
  "british literature",
  "american music",
  "american wildlife",
];

const RANDOM_TRIVIA_TOPICS = [
  "science",
  "history",
  "geography",
  "animals",
  "space",
  "music",
  "art",
  "ocean",
  "botany",
  "architecture",
  "weather",
  "mythology",
  "astronomy",
  "cooking",
  "sports",
  "technology",
];

function normalizeWordKey(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

function normalizeClueKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.,;:!?]+$/g, "");
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function fetchDatamuseContext(theme: string, previousWords: string[] = []): Promise<string> {
  try {
    const trimmed = theme && theme.trim() !== "" ? theme.trim() : "trivia";
    let queries: string[];
    if (trimmed.includes("Daily Challenge")) {
      queries = shuffleArray(DAILY_TRIVIA_TOPICS).slice(0, 2);
    } else if (trimmed === "Random Trivia") {
      queries = shuffleArray(RANDOM_TRIVIA_TOPICS).slice(0, 2);
    } else {
      queries = [trimmed];
    }

    const excludedWords = new Set(
      previousWords
        .filter((w): w is string => typeof w === "string" && w.trim().length > 0)
        .map((w) => normalizeWordKey(w))
    );

    const seenWords = new Set<string>();
    const freshWords: Array<{ word: string; numSyllables?: number; def: string }> = [];
    const fallbackWords: Array<{ word: string; numSyllables?: number; def: string }> = [];

    for (const query of queries) {
      const response = await fetch(
        `https://api.datamuse.com/words?ml=${encodeURIComponent(query)}&md=d,s&max=100`
      );
      if (!response.ok) continue;

      const data = await response.json();
      if (!Array.isArray(data)) continue;

      for (const w of data) {
        if (
          !w ||
          typeof w.word !== "string" ||
          !Array.isArray(w.defs) ||
          w.defs.length === 0 ||
          !/^[a-zA-Z]+$/.test(w.word)
        ) {
          continue;
        }
        const key = normalizeWordKey(w.word);
        if (!key || seenWords.has(key)) continue;
        seenWords.add(key);

        const def = String(w.defs[0]).split("\t").pop()?.trim() || "";
        if (!def) continue;

        const entry = { word: w.word, numSyllables: w.numSyllables, def };
        if (excludedWords.has(key)) {
          fallbackWords.push(entry);
        } else {
          freshWords.push(entry);
        }
      }

      if (freshWords.length >= 30) {
        break;
      }
    }

    const shuffledFresh = shuffleArray(freshWords);
    let selected = shuffledFresh.slice(0, 30);
    if (selected.length < 15 && fallbackWords.length > 0) {
      const needed = 15 - selected.length;
      selected = [...selected, ...shuffleArray(fallbackWords).slice(0, needed)];
    }

    if (selected.length === 0) return "";

    let context =
      "\nDATAMUSE API WORD SUGGESTIONS (You are highly encouraged to use these fresh, unused words and definitions):\n";
    selected.forEach((w) => {
      context += `- Word: ${w.word.toUpperCase()} (Syllables: ${w.numSyllables}) | Definition: ${w.def}\n`;
    });
    return context;
  } catch (e) {
    console.error("Datamuse fetch error:", e);
    return "";
  }
}

interface DuplicateReport {
  internalWords: string[];
  internalClues: string[];
  historicalWords: string[];
  historicalClues: string[];
  score: number;
}

function analyzePuzzleDuplicates(
  clues: Array<{ text?: string; answer?: string; syllables?: Array<{ text?: string }> }>,
  prevWordSet: Set<string>,
  prevClueSet: Set<string>
): DuplicateReport {
  const seenWords = new Set<string>();
  const seenClues = new Set<string>();
  const internalWords = new Set<string>();
  const internalClues = new Set<string>();
  const historicalWords = new Set<string>();
  const historicalClues = new Set<string>();

  for (const clue of clues) {
    const rawAnswer =
      typeof clue.answer === "string" && clue.answer.trim().length > 0
        ? clue.answer
        : Array.isArray(clue.syllables)
          ? clue.syllables.map((s) => s?.text || "").join("")
          : "";
    const normWord = normalizeWordKey(rawAnswer);
    const normClue = typeof clue.text === "string" ? normalizeClueKey(clue.text) : "";

    if (normWord) {
      if (seenWords.has(normWord)) internalWords.add(normWord);
      seenWords.add(normWord);
      if (prevWordSet.has(normWord)) historicalWords.add(normWord);
    }
    if (normClue) {
      if (seenClues.has(normClue)) internalClues.add(normClue);
      seenClues.add(normClue);
      if (prevClueSet.has(normClue)) historicalClues.add(clue.text!.trim());
    }
  }

  const score =
    (internalWords.size + internalClues.size) * 10 +
    historicalWords.size +
    historicalClues.size;

  return {
    internalWords: [...internalWords],
    internalClues: [...internalClues],
    historicalWords: [...historicalWords],
    historicalClues: [...historicalClues],
    score,
  };
}

const PUZZLE_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    theme: { type: "string" },
    hiddenMessage: { type: "string" },
    clues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "number" },
          text: { type: "string" },
          answer: { type: "string" },
          syllables: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                text: { type: "string" },
                messageIndex: { type: "number" },
              },
              required: ["id", "text"],
            },
          },
        },
        required: ["id", "text", "answer", "syllables"],
      },
    },
  },
  required: ["id", "theme", "hiddenMessage", "clues"],
};

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "1mb" }));

  // API routes FIRST
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  app.get("/api/gemini/health", (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const ai = getGeminiClient();
      if (!ai) {
        return res.json({ status: "missing_key" });
      }
      if (getAvailableModels().length === 0) {
        return res.json({ status: "error", error: getSoonestCooldownMessage() });
      }
      return res.json({ status: "connected" });
    } catch (error) {
      console.error("Gemini health check error:", error);
      return res.json({ status: "error", error: "Failed to check Gemini API status." });
    }
  });

  app.post("/api/gemini/puzzle", async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      return res.status(503).json({
        error: "GEMINI_API_KEY is not configured. Please check your API key in Settings > Secrets.",
      });
    }
    const availableModels = getAvailableModels();
    if (availableModels.length === 0) {
      return res.status(429).json({
        error: getSoonestCooldownMessage(),
      });
    }

    const body = req.body ?? {};
    const theme = typeof body.theme === "string" ? body.theme.trim().slice(0, 200) : "";
    const hiddenMessage =
      typeof body.hiddenMessage === "string" ? body.hiddenMessage.trim().slice(0, 80) : "";
    const instructions =
      typeof body.instructions === "string" ? body.instructions.trim().slice(0, 1000) : "";
    const rawDifficulty = typeof body.difficulty === "string" ? body.difficulty.trim() : "Medium";
    const difficulty = ALLOWED_DIFFICULTIES.has(rawDifficulty) ? rawDifficulty : "Medium";
    const previousWords: string[] = Array.isArray(body.previousWords)
      ? body.previousWords
          .filter((w: unknown): w is string => typeof w === "string" && w.trim().length > 0)
          .map((w: string) => w.trim().slice(0, 40))
          .slice(0, 200)
      : [];
    const previousClues: string[] = Array.isArray(body.previousClues)
      ? body.previousClues
          .filter((c: unknown): c is string => typeof c === "string" && c.trim().length > 0)
          .map((c: string) => c.trim().slice(0, 140))
          .slice(0, 150)
      : [];

    if (!theme) {
      return res.status(400).json({ error: "Theme is required." });
    }

    const prevWordSet = new Set<string>(
      previousWords.map((w) => normalizeWordKey(w)).filter(Boolean)
    );
    const prevClueSet = new Set<string>(
      previousClues.map((c) => normalizeClueKey(c)).filter(Boolean)
    );

    let difficultyPrompt = "";
    if (difficulty === "Easy") {
      difficultyPrompt =
        "Use simpler words. Exactly 4 clues total. Number of syllables per clue random.";
    } else if (difficulty === "Hard") {
      difficultyPrompt =
        "Use complex words. Exactly 9 clues total. Number of syllables per clue random. Include challenging vocabulary.";
    } else {
      difficultyPrompt =
        "Use standard words. Exactly 6 clues total. Number of syllables per clue random.";
    }

    const isValidPuzzle = (candidate: any): boolean =>
      Boolean(
        candidate &&
          typeof candidate.id === "string" &&
          typeof candidate.theme === "string" &&
          typeof candidate.hiddenMessage === "string" &&
          Array.isArray(candidate.clues)
      );

    const requestPuzzle = async (promptText: string): Promise<any | null> => {
      const modelsNow = getAvailableModels();
      if (modelsNow.length === 0) {
        return null;
      }
      let lastRateLimitError: { status: number; message: string; retryAfterMs?: number } | null = null;
      for (const model of modelsNow) {
        try {
          const interaction = await withRetry(() =>
            ai.interactions.create({
              model,
              input: promptText,
              store: false,
              response_format: {
                type: "text",
                mime_type: "application/json",
                schema: PUZZLE_RESPONSE_SCHEMA,
              },
            })
          );
          const jsonText = interaction.output_text?.trim();
          if (!jsonText) {
            throw new Error("No response received from Gemini API.");
          }
          const parsedCandidate = JSON.parse(jsonText);
          if (!isValidPuzzle(parsedCandidate)) {
            throw new Error("Invalid puzzle format returned by Gemini API.");
          }
          return parsedCandidate;
        } catch (modelError) {
          const formatted = formatGeminiError(modelError);
          if (formatted.status === 429) {
            const cooldownMs = formatted.retryAfterMs ?? 60_000;
            modelCooldowns.set(model, {
              until: Date.now() + cooldownMs,
              message: formatted.message,
            });
            lastRateLimitError = formatted;
            console.warn(`Gemini model ${model} rate-limited; trying fallback if available.`);
            continue;
          }
          throw modelError;
        }
      }
      if (lastRateLimitError) {
        const err = new Error(lastRateLimitError.message) as Error & { status?: number };
        err.status = 429;
        throw err;
      }
      return null;
    };

    try {
      const datamuseContext = await fetchDatamuseContext(theme, previousWords);
      const avoidWordsPrompt =
        previousWords.length > 0
          ? `\n- DO NOT reuse any of these previously used answer words: ${previousWords.join(", ")}.`
          : "";
      const avoidCluesPrompt =
        previousClues.length > 0
          ? `\n- DO NOT reuse or closely repeat any of these previously used clues: ${previousClues.slice(0, 60).join(" | ")}.`
          : "";

      const basePrompt = `Create a Syllacrostic puzzle.
  Theme: ${theme}
  ${hiddenMessage ? `Hidden Message: ${hiddenMessage.toUpperCase()}` : `Hidden Message: Choose a random 1-2 word phrase (5-8 letters total).`}
  Difficulty: ${difficulty} - ${difficultyPrompt}
  ${instructions ? `Additional Instructions:\n${instructions}` : ""}
  ${datamuseContext}

  CRITICAL NO-REPEAT RULES:
  - Every clue inside this puzzle MUST have a UNIQUE 'answer' word and a UNIQUE 'text' clue.${avoidWordsPrompt}${avoidCluesPrompt}

  CRITICAL RULES FOR CLUES AND ANSWERS:
  1. For each clue, you MUST provide the 'text' (the hint) and the 'answer' (the full word).
  2. The 'answer' MUST perfectly match the 'text' clue. They must be highly relevant to each other.
  3. The 'syllables' array MUST contain the 'answer' split into valid syllables (uppercase). When combined, the syllables must exactly equal the 'answer'.
  4. Ensure syllables are logically split (e.g., WA-TER, COM-PU-TER). If using a word from the Datamuse suggestions, ensure the number of syllables matches the Datamuse count.
  
  RULES FOR THE HIDDEN MESSAGE:
  5. The hidden message is revealed by taking the FIRST LETTER of specific syllables in order.
  6. Assign a \`messageIndex\` (starting from 1) to the syllables whose first letter matches the hidden message characters (ignoring spaces).
  7. Every non-space letter in the hidden message MUST have exactly one corresponding syllable with that \`messageIndex\`.
  8. The total number of \`messageIndex\` properties MUST exactly equal the number of non-space characters in the hidden message.`;

      let bestPuzzle = await requestPuzzle(basePrompt);
      if (!bestPuzzle) {
        return res.status(429).json({ error: getSoonestCooldownMessage() });
      }

      let bestReport = analyzePuzzleDuplicates(bestPuzzle.clues, prevWordSet, prevClueSet);

      // Perform at most one targeted regeneration if any internal or historical duplicates slipped in.
      if (bestReport.score > 0 && getAvailableModels().length > 0) {
        const collidingWords = [
          ...new Set([...bestReport.internalWords, ...bestReport.historicalWords]),
        ];
        const collidingClues = [
          ...new Set([...bestReport.internalClues, ...bestReport.historicalClues]),
        ];
        const repairPrompt = `${basePrompt}

  REGENERATION CORRECTION (Your previous draft had repeat word/clue pairs):
  - Strictly exclude these colliding words: ${collidingWords.length > 0 ? collidingWords.join(", ") : "none"}.
  - Strictly exclude these colliding clues: ${collidingClues.length > 0 ? collidingClues.join(" | ") : "none"}.
  - Ensure all ${difficulty === "Easy" ? 4 : difficulty === "Hard" ? 9 : 6} answer words and clues in this puzzle are completely unique.`;

        try {
          const repaired = await requestPuzzle(repairPrompt);
          if (repaired) {
            const repairedReport = analyzePuzzleDuplicates(
              repaired.clues,
              prevWordSet,
              prevClueSet
            );
            if (repairedReport.score < bestReport.score) {
              bestPuzzle = repaired;
              bestReport = repairedReport;
            }
          }
        } catch (repairErr) {
          console.warn("Duplicate repair attempt skipped:", repairErr instanceof Error ? repairErr.message : repairErr);
        }
      }

      return res.json(bestPuzzle);
    } catch (error) {
      const formatted = formatGeminiError(error);
      if (formatted.status === 429) {
        console.warn("Gemini puzzle generation rate-limited.");
      } else {
        console.error("Gemini puzzle generation error:", error);
      }
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.get("/api/words/:word", async (req, res) => {
    try {
      const word = req.params.word;
      const apiKey = process.env.WORDS_API_KEY;

      if (!apiKey) {
        return res.status(500).json({ error: "WORDS_API_KEY is not configured" });
      }

      const response = await fetch(
        `https://wordsapiv1.p.rapidapi.com/words/${encodeURIComponent(word)}`,
        {
          headers: {
            "x-rapidapi-key": apiKey,
            "x-rapidapi-host": "wordsapiv1.p.rapidapi.com",
          },
        }
      );

      if (!response.ok) {
        return res.status(response.status).json({ error: "Failed to fetch from WordsAPI" });
      }

      const data = await response.json();
      res.json(data);
    } catch (error) {
      console.error("WordsAPI error:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      if (req.path.startsWith("/api/")) {
        return res.status(404).json({ error: "API route not found." });
      }
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();

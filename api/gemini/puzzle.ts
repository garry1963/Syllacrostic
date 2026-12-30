import { GoogleGenAI } from '@google/genai';

interface ApiRequest {
  method?: string;
  body?: unknown;
}

interface ApiResponse {
  setHeader(name: string, value: string): void;
  status(code: number): ApiResponse;
  json(data: unknown): void;
}

const GEMINI_MODELS = ['gemini-helium', 'gemini-3.5-flash-lite'] as const;
const ALLOWED_DIFFICULTIES = new Set(['Easy', 'Medium', 'Hard']);

const DAILY_TRIVIA_TOPICS = [
  'british history',
  'american history',
  'london landmarks',
  'american geography',
  'british culture',
  'us presidents',
  'british royalty',
  'american inventions',
  'uk geography',
  'british literature',
  'american music',
  'american wildlife',
];

const RANDOM_TRIVIA_TOPICS = [
  'science',
  'history',
  'geography',
  'animals',
  'space',
  'music',
  'art',
  'ocean',
  'botany',
  'architecture',
  'weather',
  'mythology',
  'astronomy',
  'cooking',
  'sports',
  'technology',
];

const PUZZLE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    theme: { type: 'string' },
    hiddenMessage: { type: 'string' },
    clues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'number' },
          text: { type: 'string' },
          answer: { type: 'string' },
          syllables: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                messageIndex: { type: 'number' },
              },
              required: ['id', 'text'],
            },
          },
        },
        required: ['id', 'text', 'answer', 'syllables'],
      },
    },
  },
  required: ['id', 'theme', 'hiddenMessage', 'clues'],
};

function normalizeWordKey(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

function normalizeClueKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,;:!?]+$/g, '');
}

function shuffleArray<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function getErrorStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null) {
    const err = error as { status?: number; statusCode?: number };
    if (typeof err.status === 'number') return err.status;
    if (typeof err.statusCode === 'number') return err.statusCode;
  }
  return undefined;
}

function formatGeminiError(error: unknown): { status: number; message: string } {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const statusCode = getErrorStatus(error);

  if (
    statusCode === 403 ||
    rawMessage.includes('PERMISSION_DENIED') ||
    rawMessage.includes('API_KEY_INVALID')
  ) {
    return {
      status: statusCode === 403 ? 403 : 400,
      message: 'Gemini API key error. Please check your API key in Settings > Secrets.',
    };
  }
  if (
    statusCode === 429 ||
    rawMessage.includes('RESOURCE_EXHAUSTED') ||
    rawMessage.includes('Rate limit exceeded') ||
    rawMessage.includes('too_many_requests')
  ) {
    const retryMatch = rawMessage.match(/retry in\s+([0-9hms.\s]+)/i);
    const retryHint = retryMatch ? ` Please retry in ${retryMatch[1].trim().replace(/\.$/, '')}` : ' Please try again later';
    return {
      status: 429,
      message: `Gemini API rate limit reached.${retryHint}, or select a billing-enabled API key to increase your quota.`,
    };
  }
  if (statusCode === 404 || rawMessage.includes('NOT_FOUND')) {
    return { status: 502, message: 'Requested Gemini model is currently unavailable.' };
  }
  return { status: 502, message: 'Failed to communicate with the Gemini API. Please try again.' };
}

async function fetchDatamuseContext(theme: string, previousWords: string[]): Promise<string> {
  try {
    const trimmed = theme.trim() || 'trivia';
    const queries = trimmed.includes('Daily Challenge')
      ? shuffleArray(DAILY_TRIVIA_TOPICS).slice(0, 2)
      : trimmed === 'Random Trivia'
        ? shuffleArray(RANDOM_TRIVIA_TOPICS).slice(0, 2)
        : [trimmed];

    const excludedWords = new Set(previousWords.map((w) => normalizeWordKey(w)).filter(Boolean));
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
          typeof w.word !== 'string' ||
          !Array.isArray(w.defs) ||
          w.defs.length === 0 ||
          !/^[a-zA-Z]+$/.test(w.word)
        ) {
          continue;
        }
        const key = normalizeWordKey(w.word);
        if (!key || seenWords.has(key)) continue;
        seenWords.add(key);

        const def = String(w.defs[0]).split('\t').pop()?.trim() || '';
        if (!def) continue;

        const entry = { word: w.word, numSyllables: w.numSyllables, def };
        if (excludedWords.has(key)) {
          fallbackWords.push(entry);
        } else {
          freshWords.push(entry);
        }
      }

      if (freshWords.length >= 30) break;
    }

    let selected = shuffleArray(freshWords).slice(0, 30);
    if (selected.length < 15 && fallbackWords.length > 0) {
      selected = [...selected, ...shuffleArray(fallbackWords).slice(0, 15 - selected.length)];
    }

    if (selected.length === 0) return '';

    let context =
      '\nDATAMUSE API WORD SUGGESTIONS (You are highly encouraged to use these fresh, unused words and definitions):\n';
    selected.forEach((w) => {
      context += `- Word: ${w.word.toUpperCase()} (Syllables: ${w.numSyllables}) | Definition: ${w.def}\n`;
    });
    return context;
  } catch (e) {
    console.error('Datamuse fetch error:', e);
    return '';
  }
}

function analyzePuzzleDuplicates(
  clues: Array<{ text?: string; answer?: string; syllables?: Array<{ text?: string }> }>,
  prevWordSet: Set<string>,
  prevClueSet: Set<string>
) {
  const seenWords = new Set<string>();
  const seenClues = new Set<string>();
  const internalWords = new Set<string>();
  const internalClues = new Set<string>();
  const historicalWords = new Set<string>();
  const historicalClues = new Set<string>();

  for (const clue of clues) {
    const rawAnswer =
      typeof clue.answer === 'string' && clue.answer.trim().length > 0
        ? clue.answer
        : Array.isArray(clue.syllables)
          ? clue.syllables.map((s) => s?.text || '').join('')
          : '';
    const normWord = normalizeWordKey(rawAnswer);
    const normClue = typeof clue.text === 'string' ? normalizeClueKey(clue.text) : '';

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

  return {
    internalWords: [...internalWords],
    internalClues: [...internalClues],
    historicalWords: [...historicalWords],
    historicalClues: [...historicalClues],
    score: (internalWords.size + internalClues.size) * 10 + historicalWords.size + historicalClues.size,
  };
}

function parseBody(raw: unknown): Record<string, any> {
  if (raw && typeof raw === 'object') return raw as Record<string, any>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY is not configured on the server.',
    });
  }

  const body = parseBody(req.body);
  const theme = typeof body.theme === 'string' ? body.theme.trim().slice(0, 200) : '';
  const hiddenMessage =
    typeof body.hiddenMessage === 'string' ? body.hiddenMessage.trim().slice(0, 80) : '';
  const instructions =
    typeof body.instructions === 'string' ? body.instructions.trim().slice(0, 1000) : '';
  const rawDifficulty = typeof body.difficulty === 'string' ? body.difficulty.trim() : 'Medium';
  const difficulty = ALLOWED_DIFFICULTIES.has(rawDifficulty) ? rawDifficulty : 'Medium';
  const previousWords: string[] = Array.isArray(body.previousWords)
    ? body.previousWords
        .filter((w: unknown): w is string => typeof w === 'string' && w.trim().length > 0)
        .map((w: string) => w.trim().slice(0, 40))
        .slice(0, 200)
    : [];
  const previousClues: string[] = Array.isArray(body.previousClues)
    ? body.previousClues
        .filter((c: unknown): c is string => typeof c === 'string' && c.trim().length > 0)
        .map((c: string) => c.trim().slice(0, 140))
        .slice(0, 150)
    : [];

  if (!theme) {
    return res.status(400).json({ error: 'Theme is required.' });
  }

  const prevWordSet = new Set<string>(
    previousWords.map((w) => normalizeWordKey(w)).filter(Boolean)
  );
  const prevClueSet = new Set<string>(
    previousClues.map((c) => normalizeClueKey(c)).filter(Boolean)
  );

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const difficultyPrompt =
    difficulty === 'Easy'
      ? 'Use simpler words. Exactly 4 clues total. Number of syllables per clue random.'
      : difficulty === 'Hard'
        ? 'Use complex words. Exactly 9 clues total. Number of syllables per clue random. Include challenging vocabulary.'
        : 'Use standard words. Exactly 6 clues total. Number of syllables per clue random.';

  const requestPuzzle = async (promptText: string) => {
    let lastRateLimit: { status: number; message: string } | null = null;
    for (const model of GEMINI_MODELS) {
      try {
        const interaction = await ai.interactions.create({
          model,
          input: promptText,
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: PUZZLE_RESPONSE_SCHEMA,
          },
        });
        const jsonText = interaction.output_text?.trim();
        if (!jsonText) throw new Error('No response received from Gemini API.');
        const parsed = JSON.parse(jsonText);
        if (
          !parsed ||
          typeof parsed.id !== 'string' ||
          typeof parsed.theme !== 'string' ||
          typeof parsed.hiddenMessage !== 'string' ||
          !Array.isArray(parsed.clues)
        ) {
          throw new Error('Invalid puzzle format returned by Gemini API.');
        }
        return parsed;
      } catch (err) {
        const formatted = formatGeminiError(err);
        if (formatted.status === 429) {
          lastRateLimit = formatted;
          console.warn(`Gemini model ${model} rate-limited; trying fallback if available.`);
          continue;
        }
        throw err;
      }
    }
    const err = new Error(lastRateLimit?.message || 'Gemini API rate limit reached.') as Error & {
      status?: number;
    };
    err.status = 429;
    throw err;
  };

  try {
    const datamuseContext = await fetchDatamuseContext(theme, previousWords);
    const avoidWordsPrompt =
      previousWords.length > 0
        ? `\n- DO NOT reuse any of these previously used answer words: ${previousWords.join(', ')}.`
        : '';
    const avoidCluesPrompt =
      previousClues.length > 0
        ? `\n- DO NOT reuse or closely repeat any of these previously used clues: ${previousClues.slice(0, 60).join(' | ')}.`
        : '';

    const basePrompt = `Create a Syllacrostic puzzle.
  Theme: ${theme}
  ${hiddenMessage ? `Hidden Message: ${hiddenMessage.toUpperCase()}` : `Hidden Message: Choose a random 1-2 word phrase (5-8 letters total).`}
  Difficulty: ${difficulty} - ${difficultyPrompt}
  ${instructions ? `Additional Instructions:\n${instructions}` : ''}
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
    let bestReport = analyzePuzzleDuplicates(bestPuzzle.clues, prevWordSet, prevClueSet);

    if (bestReport.score > 0) {
      const collidingWords = [...new Set([...bestReport.internalWords, ...bestReport.historicalWords])];
      const collidingClues = [...new Set([...bestReport.internalClues, ...bestReport.historicalClues])];
      const targetClues = difficulty === 'Easy' ? 4 : difficulty === 'Hard' ? 9 : 6;
      const repairPrompt = `${basePrompt}

  REGENERATION CORRECTION (Your previous draft had repeat word/clue pairs):
  - Strictly exclude these colliding words: ${collidingWords.length > 0 ? collidingWords.join(', ') : 'none'}.
  - Strictly exclude these colliding clues: ${collidingClues.length > 0 ? collidingClues.join(' | ') : 'none'}.
  - Ensure all ${targetClues} answer words and clues in this puzzle are completely unique.`;

      try {
        const repaired = await requestPuzzle(repairPrompt);
        const repairedReport = analyzePuzzleDuplicates(repaired.clues, prevWordSet, prevClueSet);
        if (repairedReport.score < bestReport.score) {
          bestPuzzle = repaired;
        }
      } catch (repairErr) {
        console.warn('Duplicate repair attempt skipped:', repairErr instanceof Error ? repairErr.message : repairErr);
      }
    }

    return res.status(200).json(bestPuzzle);
  } catch (error) {
    const formatted = formatGeminiError(error);
    if (formatted.status === 429) {
      console.warn('Gemini puzzle generation rate-limited.');
    } else {
      console.error('Gemini puzzle generation error:', error);
    }
    return res.status(formatted.status).json({ error: formatted.message });
  }
}

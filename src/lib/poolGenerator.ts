import { PuzzleDef } from '../data';

function shuffle<T>(array: T[]): T[] {
  const newArray = [...array];
  for (let i = newArray.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newArray[i], newArray[j]] = [newArray[j], newArray[i]];
  }
  return newArray;
}

export interface WordPoolItem {
  clue: string;
  syllables: string;
}

export interface UsageHistory {
  wordLastUsed: Map<string, number>;
  clueLastUsed: Map<string, number>;
  pairLastUsed: Map<string, number>;
  recentWords: string[];
  recentClues: string[];
}

export function normalizeWord(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

export function normalizeClue(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,;:!?]+$/g, '');
}

export function makePairKey(clue: string, answer: string): string {
  return `${normalizeClue(clue)}|${normalizeWord(answer)}`;
}

export function getPoolItemWord(item: WordPoolItem): string {
  return normalizeWord(item.syllables);
}

export function getClueAnswer(clue: { answer?: string; syllables: { text: string }[] }): string {
  if (typeof clue.answer === 'string' && clue.answer.trim().length > 0) {
    return normalizeWord(clue.answer);
  }
  return normalizeWord(clue.syllables.map((s) => s.text).join(''));
}

/**
 * Builds usage recency maps from saved puzzles (index 0 = most recent).
 */
export function buildUsageHistory(puzzleDb: PuzzleDef[]): UsageHistory {
  const wordLastUsed = new Map<string, number>();
  const clueLastUsed = new Map<string, number>();
  const pairLastUsed = new Map<string, number>();
  const recentWords: string[] = [];
  const recentClues: string[] = [];

  puzzleDb.forEach((puzzle, puzzleIdx) => {
    puzzle.clues.forEach((clue) => {
      const normWord = getClueAnswer(clue);
      const normClue = normalizeClue(clue.text || '');

      if (normWord && !wordLastUsed.has(normWord)) {
        wordLastUsed.set(normWord, puzzleIdx);
        recentWords.push(normWord);
      }
      if (normClue && !clueLastUsed.has(normClue)) {
        clueLastUsed.set(normClue, puzzleIdx);
        recentClues.push(clue.text.trim());
      }
      if (normWord && normClue) {
        const key = `${normClue}|${normWord}`;
        if (!pairLastUsed.has(key)) {
          pairLastUsed.set(key, puzzleIdx);
        }
      }
    });
  });

  return { wordLastUsed, clueLastUsed, pairLastUsed, recentWords, recentClues };
}

function getLastUsedScore(item: WordPoolItem, history: UsageHistory): number | null {
  const normWord = getPoolItemWord(item);
  const normClue = normalizeClue(item.clue);
  const key = `${normClue}|${normWord}`;

  const indices: number[] = [];
  if (history.pairLastUsed.has(key)) indices.push(history.pairLastUsed.get(key)!);
  if (history.wordLastUsed.has(normWord)) indices.push(history.wordLastUsed.get(normWord)!);
  if (history.clueLastUsed.has(normClue)) indices.push(history.clueLastUsed.get(normClue)!);

  if (indices.length === 0) return null; // Completely fresh (never used)
  // Smallest index = most recently used
  return Math.min(...indices);
}

/**
 * Splits valid pool items into shuffled fresh (unused) items and
 * least-recently-used-first items, deduplicating exact word/clue pairs.
 */
function prioritizePool(
  wordPool: WordPoolItem[],
  history: UsageHistory
): { fresh: WordPoolItem[]; used: WordPoolItem[] } {
  const seenPairs = new Set<string>();
  const fresh: WordPoolItem[] = [];
  const usedWithRecency: { item: WordPoolItem; lastUsed: number; tieBreak: number }[] = [];

  const shuffled = shuffle(
    wordPool.filter(
      (item) =>
        item &&
        typeof item.clue === 'string' &&
        item.clue.trim().length > 0 &&
        typeof item.syllables === 'string' &&
        getPoolItemWord(item).length > 0
    )
  );

  for (const item of shuffled) {
    const normWord = getPoolItemWord(item);
    const normClue = normalizeClue(item.clue);
    const key = `${normClue}|${normWord}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);

    const lastUsed = getLastUsedScore(item, history);
    if (lastUsed === null) {
      fresh.push(item);
    } else {
      usedWithRecency.push({ item, lastUsed, tieBreak: Math.random() });
    }
  }

  // Sort oldest-used first (larger puzzle index = used longer ago)
  usedWithRecency.sort((a, b) => {
    if (b.lastUsed !== a.lastUsed) return b.lastUsed - a.lastUsed;
    return a.tieBreak - b.tieBreak;
  });

  return {
    fresh,
    used: usedWithRecency.map((entry) => entry.item),
  };
}

function conflictsWithSelected(
  item: WordPoolItem,
  usedWords: Set<string>,
  usedClues: Set<string>
): boolean {
  return usedWords.has(getPoolItemWord(item)) || usedClues.has(normalizeClue(item.clue));
}

function markSelected(
  item: WordPoolItem,
  usedWords: Set<string>,
  usedClues: Set<string>
): void {
  usedWords.add(getPoolItemWord(item));
  usedClues.add(normalizeClue(item.clue));
}

function countLetterMatches(item: WordPoolItem, messageChars: string[], startIdx: number): number {
  const syllables = item.syllables.split('-').map((s) => s.trim().toUpperCase());
  let tempIdx = startIdx;
  let matches = 0;
  for (const syl of syllables) {
    if (tempIdx < messageChars.length && syl.startsWith(messageChars[tempIdx])) {
      matches++;
      tempIdx++;
    }
  }
  return matches;
}

function pickBestMatchingItem(
  candidates: WordPoolItem[],
  messageChars: string[],
  charIndex: number,
  usedWords: Set<string>,
  usedClues: Set<string>
): { item: WordPoolItem; matches: number } | null {
  let best: WordPoolItem | null = null;
  let bestMatches = 0;

  for (const item of candidates) {
    if (conflictsWithSelected(item, usedWords, usedClues)) continue;
    const matches = countLetterMatches(item, messageChars, charIndex);
    // Candidates are already ordered by freshness/LRU, so keep the earlier one on ties
    // (or prefer more matches within the same tier).
    if (matches > bestMatches) {
      bestMatches = matches;
      best = item;
    }
  }

  return best ? { item: best, matches: bestMatches } : null;
}

function buildHiddenMessageAttempt(
  hiddenItem: WordPoolItem,
  fresh: WordPoolItem[],
  used: WordPoolItem[],
  targetClues: number,
  allowUsedBackfill: boolean
): WordPoolItem[] | null {
  const candidateMessage = getPoolItemWord(hiddenItem);
  const messageChars = candidateMessage.split('');
  const usedWords = new Set<string>([candidateMessage]);
  const usedClues = new Set<string>([normalizeClue(hiddenItem.clue)]);
  const selected: WordPoolItem[] = [];
  let charIndex = 0;

  while (selected.length < targetClues && charIndex < messageChars.length) {
    // Strictly prefer completely unused (fresh) items before falling back to LRU used items.
    let pick = pickBestMatchingItem(fresh, messageChars, charIndex, usedWords, usedClues);
    if (!pick && allowUsedBackfill) {
      pick = pickBestMatchingItem(used, messageChars, charIndex, usedWords, usedClues);
    }
    if (!pick) {
      return null;
    }
    selected.push(pick.item);
    markSelected(pick.item, usedWords, usedClues);
    charIndex += pick.matches;
  }

  if (charIndex !== messageChars.length) {
    return null;
  }

  // Fill remaining slots from the FRONT (fresh first, then oldest-used first).
  for (const item of fresh) {
    if (selected.length >= targetClues) break;
    if (!conflictsWithSelected(item, usedWords, usedClues)) {
      selected.push(item);
      markSelected(item, usedWords, usedClues);
    }
  }
  if (selected.length < targetClues) {
    for (const item of used) {
      if (selected.length >= targetClues) break;
      if (!conflictsWithSelected(item, usedWords, usedClues)) {
        selected.push(item);
        markSelected(item, usedWords, usedClues);
      }
    }
  }

  return selected.length === targetClues ? selected : null;
}

/**
 * Generates a puzzle from the offline word pool while strictly avoiding:
 * 1) duplicate words or clues within the same puzzle, and
 * 2) recently used word/clue pairs from puzzle history (fresh first, then LRU).
 */
export function generatePuzzleFromPool(
  wordPool: WordPoolItem[],
  puzzleDb: PuzzleDef[],
  themePrefix: string,
  difficulty: string
): PuzzleDef {
  let targetClues = 6;
  let minHiddenLen = 5;
  let maxHiddenLen = 6;

  if (difficulty === 'Easy') {
    targetClues = 4;
    minHiddenLen = 4;
    maxHiddenLen = 4;
  } else if (difficulty === 'Hard') {
    targetClues = 9;
    minHiddenLen = 6;
    maxHiddenLen = 9;
  }

  const history = buildUsageHistory(puzzleDb);
  const { fresh, used } = prioritizePool(wordPool, history);

  const validHiddenFresh = fresh.filter((item) => {
    const len = getPoolItemWord(item).length;
    return len >= minHiddenLen && len <= maxHiddenLen;
  });
  const validHiddenUsed = used.filter((item) => {
    const len = getPoolItemWord(item).length;
    return len >= minHiddenLen && len <= maxHiddenLen;
  });

  // Order candidate hidden messages: fresh first, then oldest-used first.
  const hiddenCandidates = [...validHiddenFresh, ...validHiddenUsed];

  let selected: WordPoolItem[] = [];
  let finalHiddenMessage = '';
  let success = false;

  // Pass 1: Try to build a puzzle using ONLY fresh (never-used) word/clue pairs.
  if (fresh.length >= targetClues && hiddenCandidates.length > 0) {
    const attempts = Math.min(hiddenCandidates.length, 40);
    for (let i = 0; i < attempts; i++) {
      const hiddenItem = hiddenCandidates[i];
      const result = buildHiddenMessageAttempt(hiddenItem, fresh, used, targetClues, false);
      if (result) {
        selected = result;
        finalHiddenMessage = getPoolItemWord(hiddenItem);
        success = true;
        break;
      }
    }
  }

  // Pass 2: Allow least-recently-used backfill for hidden message if fresh-only couldn't complete.
  if (!success && hiddenCandidates.length > 0) {
    const attempts = Math.min(hiddenCandidates.length, 40);
    for (let i = 0; i < attempts; i++) {
      const hiddenItem = hiddenCandidates[i];
      const result = buildHiddenMessageAttempt(hiddenItem, fresh, used, targetClues, true);
      if (result) {
        selected = result;
        finalHiddenMessage = getPoolItemWord(hiddenItem);
        success = true;
        break;
      }
    }
  }

  // Pass 3: Fallback without hidden message — still strictly fresh first, then LRU, no in-puzzle dupes.
  if (!success) {
    const usedWords = new Set<string>();
    const usedClues = new Set<string>();
    const fallbackSelected: WordPoolItem[] = [];

    for (const item of [...fresh, ...used]) {
      if (fallbackSelected.length >= targetClues) break;
      if (!conflictsWithSelected(item, usedWords, usedClues)) {
        fallbackSelected.push(item);
        markSelected(item, usedWords, usedClues);
      }
    }

    // Only if unique word/clue pairs across the entire pool are fewer than targetClues,
    // backfill remaining slots allowing distinct pair keys first, then raw pool items.
    if (fallbackSelected.length < targetClues) {
      const chosenKeys = new Set(
        fallbackSelected.map((item) => makePairKey(item.clue, getPoolItemWord(item)))
      );
      for (const item of [...fresh, ...used]) {
        if (fallbackSelected.length >= targetClues) break;
        const key = makePairKey(item.clue, getPoolItemWord(item));
        if (!chosenKeys.has(key)) {
          fallbackSelected.push(item);
          chosenKeys.add(key);
        }
      }
    }

    selected = fallbackSelected;
    finalHiddenMessage = '';
  }

  const puzzleId = `pool-${Date.now()}`;
  const formattedClues = selected.map((item, index) => {
    const syllableParts = item.syllables
      .split('-')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const answer = syllableParts.join('');
    return {
      id: index + 1,
      text: item.clue.trim(),
      answer,
      syllables: syllableParts.map((text, sIndex) => ({
        id: `${puzzleId}-c${index + 1}-s${sIndex + 1}`,
        text,
        messageIndex: undefined as number | undefined,
      })),
    };
  });

  if (finalHiddenMessage) {
    let charIndex = 0;
    const messageChars = finalHiddenMessage.split('');
    for (const clue of formattedClues) {
      for (const syllable of clue.syllables) {
        if (charIndex < messageChars.length && syllable.text.startsWith(messageChars[charIndex])) {
          syllable.messageIndex = charIndex + 1;
          charIndex++;
        }
      }
    }
  }

  return {
    id: puzzleId,
    theme: `${themePrefix} (${difficulty})`,
    hiddenMessage: finalHiddenMessage,
    clues: formattedClues,
  };
}

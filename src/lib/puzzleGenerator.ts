import { PuzzleDef } from '../data';

export type ApiConnectionStatus = 'connected' | 'error' | 'missing_key';

export async function checkApiConnection(): Promise<ApiConnectionStatus> {
  try {
    const response = await fetch('/api/gemini/health');
    if (!response.ok) {
      return 'error';
    }
    const data = await response.json();
    if (data?.status === 'connected' || data?.status === 'missing_key' || data?.status === 'error') {
      return data.status;
    }
    return 'error';
  } catch (error) {
    console.error("API Connection Error:", error);
    return 'error';
  }
}

export async function generatePuzzle(
  theme: string,
  hiddenMessage: string,
  instructions: string,
  difficulty: string,
  previousWords: string[] = [],
  previousClues: string[] = []
): Promise<PuzzleDef> {
  const sanitizedPrevWords = Array.isArray(previousWords)
    ? previousWords.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
    : [];
  const sanitizedPrevClues = Array.isArray(previousClues)
    ? previousClues.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
    : [];

  const response = await fetch('/api/gemini/puzzle', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      theme,
      hiddenMessage,
      instructions,
      difficulty,
      previousWords: sanitizedPrevWords,
      previousClues: sanitizedPrevClues,
    }),
  });

  let data: any = null;
  try {
    data = await response.json();
  } catch {
    // Non-JSON response fallback handled below
  }

  if (!response.ok) {
    throw new Error(data?.error || `Failed to generate puzzle (HTTP ${response.status})`);
  }

  if (!data || !data.id || !data.theme || !Array.isArray(data.clues)) {
    throw new Error("Invalid puzzle response received from server.");
  }

  return data as PuzzleDef;
}

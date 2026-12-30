import { PuzzleDef } from '../data';

export type ApiConnectionStatus = 'connected' | 'error' | 'missing_key';

export interface ApiConnectionResult {
  status: ApiConnectionStatus;
  error?: string;
}

export async function checkApiConnection(maxAttempts = 3): Promise<ApiConnectionResult> {
  let lastError = 'Unable to reach the puzzle server.';

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetch('/api/gemini/health', { cache: 'no-store' });
      const contentType = response.headers.get('content-type') || '';

      if (!response.ok) {
        lastError = `Server returned HTTP ${response.status}.`;
        const isTransient = response.status === 502 || response.status === 503 || response.status === 504 || response.status === 500;
        if (isTransient && attempt < maxAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
          continue;
        }
        return { status: 'error', error: lastError };
      }

      if (!contentType.includes('application/json')) {
        return {
          status: 'error',
          error: 'API endpoint returned an unexpected response instead of JSON.',
        };
      }

      const data = await response.json();
      if (data?.status === 'connected') {
        return { status: 'connected' };
      }
      if (data?.status === 'missing_key') {
        return {
          status: 'missing_key',
          error: 'GEMINI_API_KEY is not configured in Settings > Secrets.',
        };
      }
      if (data?.status === 'error') {
        return {
          status: 'error',
          error: typeof data.error === 'string' && data.error.trim() ? data.error : 'API connection error.',
        };
      }

      return { status: 'error', error: 'Unexpected API health status.' };
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'Network error contacting puzzle server.';
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
        continue;
      }
      console.error("API Connection Error:", error);
      return { status: 'error', error: lastError };
    }
  }

  return { status: 'error', error: lastError };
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

import { PuzzleDef } from '../data';

export type ApiConnectionStatus = 'connected' | 'error' | 'missing_key';

export interface ApiConnectionResult {
  status: ApiConnectionStatus;
  error?: string;
}

function describeNonJsonResponse(
  response: Response,
  rawText: string,
  endpoint: string
): string {
  const contentType = response.headers.get('content-type') || 'unknown';
  const trimmed = rawText.trim().slice(0, 120).toLowerCase();

  if (response.redirected) {
    return `Request to ${endpoint} was redirected (likely an auth or session splash page). Please refresh the page.`;
  }

  if (trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html')) {
    return `The backend server is not serving ${endpoint} (received HTML instead of JSON, HTTP ${response.status}). Make sure the full-stack server is running or re-publish the app.`;
  }

  return `Unexpected non-JSON response from ${endpoint} (HTTP ${response.status}, content-type: ${contentType}).`;
}

export async function checkApiConnection(maxAttempts = 3): Promise<ApiConnectionResult> {
  const endpoint = '/api/gemini/health';
  let lastError = 'Unable to reach the puzzle server.';

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
        },
      });

      const rawText = await response.text();

      if (!response.ok) {
        lastError = `Server returned HTTP ${response.status}.`;
        try {
          const errData = JSON.parse(rawText);
          if (typeof errData?.error === 'string' && errData.error.trim()) {
            lastError = errData.error;
          }
        } catch {
          // Keep HTTP status error
        }
        const isTransient =
          response.status === 502 ||
          response.status === 503 ||
          response.status === 504 ||
          response.status === 500;
        if (isTransient && attempt < maxAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
          continue;
        }
        return { status: 'error', error: lastError };
      }

      let data: any;
      try {
        data = JSON.parse(rawText);
      } catch {
        lastError = describeNonJsonResponse(response, rawText, endpoint);
        // Retry once in case a transient proxy interstitial returned HTML during startup.
        if (attempt < maxAttempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
          continue;
        }
        return { status: 'error', error: lastError };
      }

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
          error:
            typeof data.error === 'string' && data.error.trim()
              ? data.error
              : 'API connection error.',
        };
      }

      return { status: 'error', error: 'Unexpected API health status.' };
    } catch (error) {
      lastError =
        error instanceof Error ? error.message : 'Network error contacting puzzle server.';
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
        continue;
      }
      console.error('API Connection Error:', error);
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
  const endpoint = '/api/gemini/puzzle';
  const sanitizedPrevWords = Array.isArray(previousWords)
    ? previousWords.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
    : [];
  const sanitizedPrevClues = Array.isArray(previousClues)
    ? previousClues.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
    : [];

  const response = await fetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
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

  const rawText = await response.text();
  let data: any = null;
  try {
    data = JSON.parse(rawText);
  } catch {
    if (response.ok) {
      throw new Error(describeNonJsonResponse(response, rawText, endpoint));
    }
  }

  if (!response.ok) {
    throw new Error(data?.error || `Failed to generate puzzle (HTTP ${response.status})`);
  }

  if (!data || !data.id || !data.theme || !Array.isArray(data.clues)) {
    throw new Error('Invalid puzzle response received from server.');
  }

  return data as PuzzleDef;
}

interface ApiRequest {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
}

interface ApiResponse {
  status(code: number): ApiResponse;
  json(data: unknown): void;
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const rawWord = req.query?.word;
  const word = Array.isArray(rawWord) ? rawWord[0] : rawWord;
  if (!word || typeof word !== 'string') {
    return res.status(400).json({ error: 'Word parameter is required.' });
  }

  const apiKey = process.env.WORDS_API_KEY?.trim();
  if (!apiKey) {
    return res.status(500).json({ error: 'WORDS_API_KEY is not configured' });
  }

  try {
    const response = await fetch(
      `https://wordsapiv1.p.rapidapi.com/words/${encodeURIComponent(word)}`,
      {
        headers: {
          'x-rapidapi-key': apiKey,
          'x-rapidapi-host': 'wordsapiv1.p.rapidapi.com',
        },
      }
    );

    if (!response.ok) {
      return res.status(response.status).json({ error: 'Failed to fetch from WordsAPI' });
    }

    const data = await response.json();
    return res.status(200).json(data);
  } catch (error) {
    console.error('WordsAPI error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

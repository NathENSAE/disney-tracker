export interface TmdbMovieMetadata {
  tmdbId: number;
  rating: number | null;
  voteCount: number | null;
  releaseDate: string | null;
  overview: string | null;
  posterPath: string | null;
}

export interface DisneyClassic {
  number: number;
  title: string;
  originalTitle?: string;
  releaseYear?: number | null;
  localPoster?: string | null;
  tmdbId?: number | null;
  rating?: number | null;
  voteCount?: number | null;
  releaseDate?: string | null;
  overview?: string | null;
  posterPath?: string | null;
  metadataUpdatedAt?: string | null;
}

export const WIKIPEDIA_PAGE_TITLE = "Liste_des_Classiques_d'animation_Disney";
export const WIKIPEDIA_API_URL = `https://fr.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(
  WIKIPEDIA_PAGE_TITLE
)}&prop=text&format=json&origin=*`;

const MIN_EXPECTED_CLASSICS = 50;
const ANIMATION_GENRE_ID = 16;

interface TmdbSearchResult {
  id: number;
  title?: string;
  original_title?: string;
  release_date?: string;
  vote_average?: number;
  vote_count?: number;
  overview?: string;
  poster_path?: string | null;
  genre_ids?: number[];
}

/**
 * Normalizes a movie title for case- and spacing-insensitive matching so minor
 * Wikipedia capitalization/punctuation edits (e.g. "Winnie l'ourson" vs
 * "Winnie l'Ourson" or NBSP vs space) do not create duplicates or break watched state.
 */
export function normalizeMovieTitle(title: string): string {
  return title
    .replace(/[\u00A0\u202F]/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s*:\s*/g, ":")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function sanitizeMovieFilename(title: string): string {
  return title.replace(/[^a-zA-Z0-9 \-_]/g, "").trim();
}

function cleanCellTitle(cell: Element, preserveNbsp: boolean): string {
  const clone = cell.cloneNode(true) as Element;
  clone.querySelectorAll("sup, small").forEach((el) => el.remove());

  const firstBr = clone.querySelector("br");
  if (firstBr) {
    let node: ChildNode | null = firstBr;
    while (node) {
      const next: ChildNode | null = node.nextSibling;
      node.remove();
      node = next;
    }
  }

  let text = (clone.textContent ?? "").trim();
  if (preserveNbsp) {
    text = text.replace(/[ \t\r\n]+/g, " ");
  } else {
    text = text.replace(/[\u00A0\u202F\s]+/g, " ");
  }
  return text.trim();
}

function extractReleaseYear(cell: Element | undefined): number | null {
  if (!cell) return null;
  const text = cell.textContent ?? "";
  const matches = text.match(/\b(19\d{2}|20\d{2})\b/g);
  if (!matches || matches.length === 0) return null;
  return Math.min(...matches.map(Number));
}

export function parseWikipediaClassicsHtml(html: string): DisneyClassic[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const tables = Array.from(doc.querySelectorAll("table.wikitable"));

  for (const table of tables) {
    const headerCells = Array.from(table.querySelectorAll("tr th")).map((th) =>
      (th.textContent ?? "").trim().toLowerCase()
    );
    const looksLikeClassicsTable =
      headerCells.some((h) => h.includes("numéro") || h.includes("numero")) &&
      headerCells.some((h) => h.includes("titre"));

    if (!looksLikeClassicsTable) continue;

    const movies: DisneyClassic[] = [];
    const seen = new Set<string>();
    const rows = Array.from(table.querySelectorAll("tr"));

    for (const row of rows) {
      const cells = Array.from(row.children).filter(
        (el): el is HTMLTableCellElement => el.tagName === "TD"
      );
      if (cells.length < 3) continue;

      const numText = (cells[0].textContent ?? "").trim();
      if (!/^\d+$/.test(numText)) continue;

      const number = parseInt(numText, 10);
      const hasColspan2 = cells[1].colSpan >= 2;
      const title = cleanCellTitle(cells[1], true);
      if (!title) continue;

      const normalizedKey = normalizeMovieTitle(title);
      if (seen.has(normalizedKey)) continue;
      seen.add(normalizedKey);

      const originalTitle = hasColspan2
        ? cleanCellTitle(cells[1], false)
        : cleanCellTitle(cells[2], false);
      const dateCell = hasColspan2 ? cells[2] : cells[3];
      const releaseYear = extractReleaseYear(dateCell);

      movies.push({
        number,
        title,
        originalTitle: originalTitle || undefined,
        releaseYear,
      });
    }

    if (movies.length >= MIN_EXPECTED_CLASSICS) {
      return movies;
    }
  }

  throw new Error(
    "Unable to parse the Disney Animated Classics table from Wikipedia."
  );
}

export async function fetchWikipediaDisneyClassics(
  timeoutMs = 8000
): Promise<DisneyClassic[]> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(WIKIPEDIA_API_URL, {
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Wikipedia API returned HTTP ${response.status}`);
    }
    const data = await response.json();
    const html: string | undefined = data?.parse?.text?.["*"];
    if (!html) {
      throw new Error("Wikipedia API response missing rendered HTML.");
    }
    return parseWikipediaClassicsHtml(html);
  } finally {
    clearTimeout(timeoutId);
  }
}

function roundRating(voteAverage: number | undefined): number | null {
  if (typeof voteAverage !== "number" || Number.isNaN(voteAverage)) {
    return null;
  }
  return Math.round(voteAverage * 10) / 10;
}

function scoreTmdbCandidate(
  candidate: TmdbSearchResult,
  target: { title: string; originalTitle?: string; releaseYear?: number | null }
): number {
  let score = 0;

  const isAnimation =
    Array.isArray(candidate.genre_ids) &&
    candidate.genre_ids.includes(ANIMATION_GENRE_ID);
  if (isAnimation) score += 100;

  if (target.releaseYear && candidate.release_date) {
    const candidateYear = parseInt(candidate.release_date.slice(0, 4), 10);
    if (!Number.isNaN(candidateYear)) {
      const diff = Math.abs(candidateYear - target.releaseYear);
      if (diff === 0) score += 80;
      else if (diff === 1) score += 55;
      else if (diff === 2) score += 25;
      else if (diff > 5) score -= 100;
    }
  }

  const normFr = normalizeMovieTitle(target.title);
  const normOrig = target.originalTitle
    ? normalizeMovieTitle(target.originalTitle)
    : "";
  const candTitle = candidate.title
    ? normalizeMovieTitle(candidate.title)
    : "";
  const candOrig = candidate.original_title
    ? normalizeMovieTitle(candidate.original_title)
    : "";

  if (
    (normOrig && (candOrig === normOrig || candTitle === normOrig)) ||
    candTitle === normFr
  ) {
    score += 40;
  }

  if (candidate.poster_path) score += 15;
  if (typeof candidate.vote_count === "number" && candidate.vote_count > 0) {
    score += Math.min(Math.log10(candidate.vote_count + 1) * 10, 40);
  }

  return score;
}

function toTmdbMetadata(raw: {
  id: number;
  vote_average?: number;
  vote_count?: number;
  release_date?: string;
  overview?: string;
  poster_path?: string | null;
}): TmdbMovieMetadata {
  return {
    tmdbId: raw.id,
    rating: roundRating(raw.vote_average),
    voteCount:
      typeof raw.vote_count === "number" ? raw.vote_count : null,
    releaseDate: raw.release_date || null,
    overview: raw.overview || null,
    posterPath: raw.poster_path
      ? `https://image.tmdb.org/t/p/w500${raw.poster_path}`
      : null,
  };
}

export async function fetchTmdbMovieMetadata(movie: {
  title: string;
  originalTitle?: string;
  releaseYear?: number | null;
  tmdbId?: number | null;
}): Promise<TmdbMovieMetadata | null> {
  const apiKey = import.meta.env.VITE_TMDB_API_KEY;
  if (!apiKey) return null;

  // Direct lookup by TMDB ID when already known (exact, single request)
  if (movie.tmdbId) {
    try {
      const res = await fetch(
        `https://api.themoviedb.org/3/movie/${movie.tmdbId}?api_key=${encodeURIComponent(
          apiKey
        )}&language=fr-FR`
      );
      if (res.ok) {
        const data = await res.json();
        if (data?.id) {
          return toTmdbMetadata(data);
        }
      }
    } catch {
      // Fall back to search
    }
  }

  const cleanTitle = movie.title.replace(/[\u00A0\u202F]/g, " ").trim();
  const cleanOriginal = movie.originalTitle
    ?.replace(/[\u00A0\u202F]/g, " ")
    .trim();

  const attempts: Array<{ query: string; language: string; year?: number }> =
    [];

  if (movie.releaseYear) {
    if (cleanOriginal) {
      attempts.push({
        query: cleanOriginal,
        language: "fr-FR",
        year: movie.releaseYear,
      });
    }
    if (cleanTitle !== cleanOriginal) {
      attempts.push({
        query: cleanTitle,
        language: "fr-FR",
        year: movie.releaseYear,
      });
    }
  }

  if (cleanOriginal) {
    attempts.push({ query: cleanOriginal, language: "fr-FR" });
  }
  if (cleanTitle !== cleanOriginal) {
    attempts.push({ query: cleanTitle, language: "fr-FR" });
  }
  if (cleanOriginal) {
    attempts.push({
      query: cleanOriginal,
      language: "en-US",
      year: movie.releaseYear ?? undefined,
    });
  }

  let bestCandidate: TmdbSearchResult | null = null;
  let bestScore = -Infinity;

  for (const attempt of attempts) {
    try {
      const params = new URLSearchParams({
        api_key: apiKey,
        query: attempt.query,
        language: attempt.language,
      });
      if (attempt.year) {
        params.set("year", String(attempt.year));
      }

      const res = await fetch(
        `https://api.themoviedb.org/3/search/movie?${params.toString()}`
      );
      if (!res.ok) continue;

      const data = await res.json();
      const results: TmdbSearchResult[] = Array.isArray(data.results)
        ? data.results
        : [];

      for (const candidate of results) {
        const score = scoreTmdbCandidate(candidate, movie);
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = candidate;
        }
      }

      // Strong match (animation + year match + title/poster): stop early
      if (bestCandidate && bestScore >= 180) {
        break;
      }
    } catch {
      // Try next fallback query
    }
  }

  return bestCandidate ? toTmdbMetadata(bestCandidate) : null;
}

export async function fetchTmdbPoster(movie: {
  title: string;
  originalTitle?: string;
  releaseYear?: number | null;
  tmdbId?: number | null;
}): Promise<string | null> {
  const metadata = await fetchTmdbMovieMetadata(movie);
  return metadata?.posterPath ?? null;
}

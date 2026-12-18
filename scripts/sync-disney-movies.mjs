import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const WIKIPEDIA_PAGE = "Liste_des_Classiques_d'animation_Disney";
const WIKIPEDIA_API_URL = `https://fr.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(
  WIKIPEDIA_PAGE
)}&prop=text&format=json`;
const FIRESTORE_PROJECT_ID = "disneyapp-60462";
const FIRESTORE_BASE_URL = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/(default)/documents/movies`;

const MOVIES_DIR = path.join(ROOT_DIR, "public", "movies");
const TITLES_FILE = path.join(ROOT_DIR, "public", "disney_titles.txt");
const DATA_DIR = path.join(ROOT_DIR, "src", "data");
const MANIFEST_FILE = path.join(DATA_DIR, "disneyMovies.json");

const MIN_EXPECTED_CLASSICS = 50;
const ANIMATION_GENRE_ID = 16;

function loadTmdbApiKey() {
  if (process.env.VITE_TMDB_API_KEY) return process.env.VITE_TMDB_API_KEY;
  if (process.env.TMDB_API_KEY) return process.env.TMDB_API_KEY;
  const envPath = path.join(ROOT_DIR, ".env");
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, "utf8");
    const match = content.match(/^VITE_TMDB_API_KEY=(.+)$/m);
    if (match) return match[1].trim();
  }
  return "";
}

function normalizeMovieTitle(title) {
  return title
    .replace(/[\u00A0\u202F]/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s*:\s*/g, ":")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function sanitizeMovieFilename(title) {
  return title.replace(/[^a-zA-Z0-9 \-_]/g, "").trim();
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&#160;|&nbsp;/g, "\u00a0")
    .replace(/&#8239;/g, "\u202f")
    .replace(/&#39;|&#039;|&apos;/g, "'")
    .replace(/&#8217;/g, "’")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)));
}

function cleanCellTitle(cellHtml, preserveNbsp) {
  let s = cellHtml;
  s = s.replace(/<sup[\s\S]*?<\/sup>/gi, "");
  s = s.replace(/<small[\s\S]*?<\/small>/gi, "");
  s = s.replace(/<br\s*\/?>[\s\S]*/i, "");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeHtmlEntities(s);
  if (preserveNbsp) {
    s = s.replace(/[ \t\r\n]+/g, " ");
  } else {
    s = s.replace(/[\u00A0\u202F\s]+/g, " ");
  }
  return s.trim();
}

function extractReleaseYear(cellHtml) {
  if (!cellHtml) return null;
  const text = decodeHtmlEntities(cellHtml.replace(/<[^>]+>/g, " "));
  const matches = text.match(/\b(19\d{2}|20\d{2})\b/g);
  if (!matches || matches.length === 0) return null;
  return Math.min(...matches.map(Number));
}

async function fetchWikipediaClassics() {
  console.log(`Fetching Wikipedia page: ${WIKIPEDIA_PAGE}...`);
  const res = await fetch(WIKIPEDIA_API_URL, {
    headers: {
      "User-Agent": "DisneyTrackerSync/1.0 (https://github.com/NathENSAE/disney-tracker)",
    },
  });
  if (!res.ok) {
    throw new Error(`Wikipedia API failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  const html = data?.parse?.text?.["*"];
  if (!html) {
    throw new Error("Wikipedia API returned no HTML content.");
  }

  const tables =
    html.match(/<table[^>]*class="[^"]*wikitable[^"]*"[^>]*>[\s\S]*?<\/table>/gi) ||
    [];

  for (const table of tables) {
    const headerRowMatch = table.match(/<tr[\s\S]*?<\/tr>/i);
    const headerText = headerRowMatch
      ? decodeHtmlEntities(headerRowMatch[0].replace(/<[^>]+>/g, " ")).toLowerCase()
      : "";

    if (
      !(headerText.includes("numéro") || headerText.includes("numero")) ||
      !headerText.includes("titre")
    ) {
      continue;
    }

    const rows = table.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    const movies = [];
    const seen = new Set();

    for (const row of rows) {
      const tds = row.match(/<td[\s\S]*?<\/td>/gi);
      if (!tds || tds.length < 3) continue;

      const numText = decodeHtmlEntities(tds[0].replace(/<[^>]+>/g, "")).trim();
      if (!/^\d+$/.test(numText)) continue;

      const number = parseInt(numText, 10);
      const hasColspan2 = /colspan\s*=\s*["']?2["']?/i.test(tds[1]);
      const title = cleanCellTitle(tds[1], true);
      if (!title) continue;

      const normalizedKey = normalizeMovieTitle(title);
      if (seen.has(normalizedKey)) continue;
      seen.add(normalizedKey);

      const originalTitle = hasColspan2
        ? cleanCellTitle(tds[1], false)
        : cleanCellTitle(tds[2], false);
      const dateCell = hasColspan2 ? tds[2] : tds[3];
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

  throw new Error("Failed to locate the Disney Animated Classics table on Wikipedia.");
}

function readFirestoreNumber(field) {
  if (!field) return null;
  if (typeof field.doubleValue === "number") return field.doubleValue;
  if (field.integerValue !== undefined) return Number(field.integerValue);
  return null;
}

async function fetchFirestoreMovies() {
  const docs = new Map();
  let pageToken = null;

  try {
    while (true) {
      const url = pageToken
        ? `${FIRESTORE_BASE_URL}?pageSize=300&pageToken=${encodeURIComponent(pageToken)}`
        : `${FIRESTORE_BASE_URL}?pageSize=300`;
      const res = await fetch(url);
      if (!res.ok) {
        console.warn(`Warning: Firestore fetch returned HTTP ${res.status}`);
        break;
      }
      const data = await res.json();
      for (const doc of data.documents || []) {
        const docId = decodeURIComponent(doc.name.split("/").pop());
        if (docId === "watched") continue;
        docs.set(normalizeMovieTitle(docId), {
          docId,
          posterPath: doc.fields?.posterPath?.stringValue || null,
          tmdbId: readFirestoreNumber(doc.fields?.tmdbId),
          rating: readFirestoreNumber(doc.fields?.rating),
          voteCount: readFirestoreNumber(doc.fields?.voteCount),
          releaseDate: doc.fields?.releaseDate?.stringValue || null,
          overview: doc.fields?.overview?.stringValue || null,
        });
      }
      if (!data.nextPageToken) break;
      pageToken = data.nextPageToken;
    }
  } catch (err) {
    console.warn("Warning: Could not read Firestore:", err.message);
  }

  return docs;
}

function roundRating(voteAverage) {
  if (typeof voteAverage !== "number" || Number.isNaN(voteAverage)) return null;
  return Math.round(voteAverage * 10) / 10;
}

function scoreTmdbCandidate(candidate, target) {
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
  const candTitle = candidate.title ? normalizeMovieTitle(candidate.title) : "";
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

function toTmdbMetadata(raw) {
  return {
    tmdbId: raw.id,
    rating: roundRating(raw.vote_average),
    voteCount: typeof raw.vote_count === "number" ? raw.vote_count : null,
    releaseDate: raw.release_date || null,
    overview: raw.overview || null,
    posterPath: raw.poster_path
      ? `https://image.tmdb.org/t/p/w500${raw.poster_path}`
      : null,
  };
}

async function fetchTmdbMovieMetadata(movie, apiKey, knownTmdbId = null) {
  if (!apiKey) return null;

  if (knownTmdbId) {
    try {
      const res = await fetch(
        `https://api.themoviedb.org/3/movie/${knownTmdbId}?api_key=${encodeURIComponent(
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

  const attempts = [];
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

  let bestCandidate = null;
  let bestScore = -Infinity;

  for (const attempt of attempts) {
    const params = new URLSearchParams({
      api_key: apiKey,
      query: attempt.query,
      language: attempt.language,
    });
    if (attempt.year) params.set("year", String(attempt.year));

    try {
      const res = await fetch(
        `https://api.themoviedb.org/3/search/movie?${params.toString()}`
      );
      if (!res.ok) continue;
      const data = await res.json();
      for (const candidate of data.results || []) {
        const score = scoreTmdbCandidate(candidate, movie);
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = candidate;
        }
      }
      if (bestCandidate && bestScore >= 180) {
        break;
      }
    } catch {
      // Try next query
    }
  }

  return bestCandidate ? toTmdbMetadata(bestCandidate) : null;
}

async function downloadPoster(imageUrl, destPath) {
  const res = await fetch(imageUrl, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!res.ok) {
    throw new Error(`Image download failed with HTTP ${res.status}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buffer);
}

async function syncMovieToFirestore(movie, metadata, existsInFirestore, updatedAt) {
  const fields = {
    title: { stringValue: movie.title },
    number: { integerValue: String(movie.number) },
    metadataUpdatedAt: { stringValue: updatedAt },
  };

  if (!existsInFirestore) {
    fields.status = { stringValue: "Non vu" };
  }
  if (movie.originalTitle) {
    fields.originalTitle = { stringValue: movie.originalTitle };
  }
  if (movie.releaseYear) {
    fields.releaseYear = { integerValue: String(movie.releaseYear) };
  }
  if (metadata?.tmdbId) {
    fields.tmdbId = { integerValue: String(metadata.tmdbId) };
  }
  if (typeof metadata?.rating === "number") {
    fields.rating = { doubleValue: metadata.rating };
  }
  if (typeof metadata?.voteCount === "number") {
    fields.voteCount = { integerValue: String(metadata.voteCount) };
  }
  if (metadata?.releaseDate) {
    fields.releaseDate = { stringValue: metadata.releaseDate };
  }
  if (metadata?.overview) {
    fields.overview = { stringValue: metadata.overview };
  }
  if (metadata?.posterPath) {
    fields.posterPath = { stringValue: metadata.posterPath };
  }

  const params = new URLSearchParams();
  if (!existsInFirestore) {
    params.set("currentDocument.exists", "false");
  } else {
    for (const key of Object.keys(fields)) {
      params.append("updateMask.fieldPaths", key);
    }
  }

  const url = `${FIRESTORE_BASE_URL}/${encodeURIComponent(
    movie.title
  )}?${params.toString()}`;

  const res = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields }),
  });

  if (res.ok) {
    if (!existsInFirestore) {
      console.log(`  + Added "${movie.title}" to Firestore.`);
    }
  } else {
    console.warn(
      `  ! Failed to sync "${movie.title}" to Firestore (HTTP ${res.status})`
    );
  }
}

async function main() {
  const skipFirestore = process.argv.includes("--no-firestore");
  const refreshPosters = process.argv.includes("--refresh-posters");
  const tmdbApiKey = loadTmdbApiKey();
  const updatedAt = new Date().toISOString();

  fs.mkdirSync(MOVIES_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });

  // Load previous manifest to detect TMDB poster URL updates
  const previousPosterByKey = new Map();
  if (fs.existsSync(MANIFEST_FILE)) {
    try {
      const prev = JSON.parse(fs.readFileSync(MANIFEST_FILE, "utf8"));
      for (const item of prev) {
        if (item?.title && item?.posterPath) {
          previousPosterByKey.set(
            normalizeMovieTitle(item.title),
            item.posterPath
          );
        }
      }
    } catch {
      // Ignore malformed previous manifest
    }
  }

  const [wikiMovies, firestoreMovies] = await Promise.all([
    fetchWikipediaClassics(),
    fetchFirestoreMovies(),
  ]);

  console.log(
    `Found ${wikiMovies.length} Disney Animated Classics on Wikipedia and ${firestoreMovies.size} docs in Firestore.`
  );

  // Build case-insensitive map of existing local image files in public/movies/
  const existingFiles = new Map();
  for (const filename of fs.readdirSync(MOVIES_DIR)) {
    if (filename.toLowerCase().endsWith(".jpg")) {
      existingFiles.set(filename.toLowerCase(), filename);
    }
  }

  const manifest = [];

  for (const wikiMovie of wikiMovies) {
    const normalizedKey = normalizeMovieTitle(wikiMovie.title);
    const existingFirestore = firestoreMovies.get(normalizedKey);
    const canonicalTitle = existingFirestore?.docId ?? wikiMovie.title;

    const tmdbMeta = await fetchTmdbMovieMetadata(
      wikiMovie,
      tmdbApiKey,
      existingFirestore?.tmdbId ?? null
    );

    const safeName = sanitizeMovieFilename(canonicalTitle);
    const expectedFilename = `${safeName}.jpg`;
    let matchedFilename = existingFiles.get(expectedFilename.toLowerCase()) || null;
    const posterPath = tmdbMeta?.posterPath || existingFirestore?.posterPath || null;
    const previousPosterPath = previousPosterByKey.get(normalizedKey) || null;
    const posterChanged = Boolean(
      posterPath && previousPosterPath && posterPath !== previousPosterPath
    );

    if (safeName && posterPath && (!matchedFilename || refreshPosters || posterChanged)) {
      const targetFilename = matchedFilename || expectedFilename;
      const destPath = path.join(MOVIES_DIR, targetFilename);
      try {
        console.log(`Downloading poster for "${canonicalTitle}" -> ${targetFilename}`);
        await downloadPoster(posterPath, destPath);
        matchedFilename = targetFilename;
        existingFiles.set(targetFilename.toLowerCase(), targetFilename);
      } catch (err) {
        console.warn(
          `  ! Could not download poster for "${canonicalTitle}": ${err.message}`
        );
      }
    }

    if (!skipFirestore) {
      await syncMovieToFirestore(
        { ...wikiMovie, title: canonicalTitle },
        tmdbMeta,
        Boolean(existingFirestore),
        updatedAt
      );
    }

    manifest.push({
      number: wikiMovie.number,
      title: canonicalTitle,
      originalTitle: wikiMovie.originalTitle ?? null,
      releaseYear: wikiMovie.releaseYear ?? null,
      localPoster: matchedFilename ? `/movies/${matchedFilename}` : null,
      tmdbId: tmdbMeta?.tmdbId ?? existingFirestore?.tmdbId ?? null,
      rating: tmdbMeta?.rating ?? existingFirestore?.rating ?? null,
      voteCount: tmdbMeta?.voteCount ?? existingFirestore?.voteCount ?? null,
      releaseDate: tmdbMeta?.releaseDate ?? existingFirestore?.releaseDate ?? null,
      overview: tmdbMeta?.overview ?? existingFirestore?.overview ?? null,
      posterPath,
      metadataUpdatedAt: updatedAt,
    });
  }

  const titlesText = manifest.map((m) => m.title).join("\n") + "\n";
  fs.writeFileSync(TITLES_FILE, titlesText, "utf8");
  fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  const withRating = manifest.filter((m) => typeof m.rating === "number" && m.rating > 0).length;
  console.log(
    `Synced ${manifest.length} movies successfully (${withRating}/${manifest.length} with TMDB ratings).`
  );
}

main().catch((err) => {
  console.error("Sync failed:", err);
  process.exit(1);
});

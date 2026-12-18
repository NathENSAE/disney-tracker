import { useState, useEffect } from "react";
import { db } from "@/firebaseConfig";
import {
  doc,
  collection,
  setDoc,
  getDoc,
  getDocs,
} from "firebase/firestore";
import staticMoviesData from "@/data/disneyMovies.json";
import {
  DisneyClassic,
  fetchTmdbMovieMetadata,
  fetchWikipediaDisneyClassics,
  normalizeMovieTitle,
} from "@/lib/disneyCatalog";

export interface MovieMetadata {
  tmdbId?: number | null;
  rating?: number | null;
  voteCount?: number | null;
  releaseYear?: number | null;
  releaseDate?: string | null;
  overview?: string | null;
  originalTitle?: string | null;
  posterPath?: string | null;
  number?: number | null;
  metadataUpdatedAt?: string | null;
}

export interface UseMoviesReturn {
  movies: string[];
  filteredMovies: string[];
  watched: Set<string>;
  movieImages: Record<string, string>;
  movieMetadata: Record<string, MovieMetadata>;
  loading: boolean;
  setFilteredMovies: (movies: string[]) => void;
  toggleWatched: (movie: string) => Promise<void>;
  filterMovies: (query: string) => void;
}

interface FirestoreMovieRecord extends MovieMetadata {
  id: string;
}

interface PendingMetadataSyncItem {
  title: string;
  originalTitle?: string;
  releaseYear?: number | null;
  number?: number;
  tmdbId?: number | null;
  existsInFirestore: boolean;
  hasLocalPoster: boolean;
}

const METADATA_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const TMDB_CONCURRENCY = 5;

const staticMovies: DisneyClassic[] = staticMoviesData as DisneyClassic[];
const staticMoviesByKey = new Map<string, DisneyClassic>(
  staticMovies.map((m) => [normalizeMovieTitle(m.title), m])
);

function isMetadataStale(updatedAt: string | null | undefined): boolean {
  if (!updatedAt) return true;
  const timestamp = Date.parse(updatedAt);
  if (Number.isNaN(timestamp)) return true;
  return Date.now() - timestamp > METADATA_REFRESH_TTL_MS;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let index = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (index < items.length) {
        const current = items[index++];
        await worker(current);
      }
    }
  );
  await Promise.all(runners);
}

export function useMovies(): UseMoviesReturn {
  const [movies, setMovies] = useState<string[]>([]);
  const [filteredMovies, setFilteredMovies] = useState<string[]>([]);
  const [movieImages, setMovieImages] = useState<Record<string, string>>({});
  const [movieMetadata, setMovieMetadata] = useState<
    Record<string, MovieMetadata>
  >({});
  const [watched, setWatched] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;

    const loadWatchedMovies = async () => {
      try {
        const docRef = doc(db, "movies", "watched");
        const docSnap = await getDoc(docRef);
        if (docSnap.exists() && isMounted) {
          const watchedList = docSnap.data().movies;
          if (Array.isArray(watchedList)) {
            setWatched(new Set(watchedList));
          }
        }
      } catch (error) {
        console.error("Error loading watched movies:", error);
      }
    };

    const loadFirestoreMovies = async (): Promise<
      Map<string, FirestoreMovieRecord>
    > => {
      const firestoreByKey = new Map<string, FirestoreMovieRecord>();
      try {
        const moviesCollection = collection(db, "movies");
        const querySnapshot = await getDocs(moviesCollection);

        querySnapshot.forEach((snapshotDoc) => {
          // "watched" is the document storing the user's watched list, not a movie itself
          if (snapshotDoc.id === "watched") return;
          const data = snapshotDoc.data();
          firestoreByKey.set(normalizeMovieTitle(snapshotDoc.id), {
            id: snapshotDoc.id,
            tmdbId: typeof data.tmdbId === "number" ? data.tmdbId : null,
            rating: typeof data.rating === "number" ? data.rating : null,
            voteCount:
              typeof data.voteCount === "number" ? data.voteCount : null,
            releaseYear:
              typeof data.releaseYear === "number" ? data.releaseYear : null,
            releaseDate:
              typeof data.releaseDate === "string" ? data.releaseDate : null,
            overview: typeof data.overview === "string" ? data.overview : null,
            originalTitle:
              typeof data.originalTitle === "string"
                ? data.originalTitle
                : null,
            posterPath:
              typeof data.posterPath === "string" ? data.posterPath : null,
            number: typeof data.number === "number" ? data.number : null,
            metadataUpdatedAt:
              typeof data.metadataUpdatedAt === "string"
                ? data.metadataUpdatedAt
                : null,
          });
        });
      } catch (error) {
        console.error("Error loading movies from Firestore:", error);
      }
      return firestoreByKey;
    };

    const loadAndSyncMovies = async () => {
      const [wikiResult, firestoreByKey] = await Promise.all([
        fetchWikipediaDisneyClassics().catch((error) => {
          console.warn(
            "Could not fetch live Wikipedia Disney list, falling back to cached catalog:",
            error
          );
          return null;
        }),
        loadFirestoreMovies(),
      ]);

      if (!isMounted) return;

      const resolvedImages: Record<string, string> = {};
      const resolvedMetadata: Record<string, MovieMetadata> = {};
      const resolvedMovies: string[] = [];
      const pendingSync: PendingMetadataSyncItem[] = [];
      const seenKeys = new Set<string>();

      const registerMovie = (
        canonicalTitle: string,
        wikiMovie: DisneyClassic | null,
        staticMatch: DisneyClassic | undefined,
        firestoreMatch: FirestoreMovieRecord | undefined
      ) => {
        resolvedMovies.push(canonicalTitle);

        const localPoster = staticMatch?.localPoster ?? null;
        const posterUrl =
          localPoster ||
          firestoreMatch?.posterPath ||
          staticMatch?.posterPath ||
          null;
        if (posterUrl) {
          resolvedImages[canonicalTitle] = posterUrl;
        }

        const mergedMeta: MovieMetadata = {
          tmdbId: firestoreMatch?.tmdbId ?? staticMatch?.tmdbId ?? null,
          rating: firestoreMatch?.rating ?? staticMatch?.rating ?? null,
          voteCount:
            firestoreMatch?.voteCount ?? staticMatch?.voteCount ?? null,
          releaseYear:
            wikiMovie?.releaseYear ??
            firestoreMatch?.releaseYear ??
            staticMatch?.releaseYear ??
            null,
          releaseDate:
            firestoreMatch?.releaseDate ?? staticMatch?.releaseDate ?? null,
          overview: firestoreMatch?.overview ?? staticMatch?.overview ?? null,
          originalTitle:
            wikiMovie?.originalTitle ??
            firestoreMatch?.originalTitle ??
            staticMatch?.originalTitle ??
            null,
          posterPath:
            firestoreMatch?.posterPath ?? staticMatch?.posterPath ?? null,
          number:
            wikiMovie?.number ??
            firestoreMatch?.number ??
            staticMatch?.number ??
            null,
          metadataUpdatedAt:
            firestoreMatch?.metadataUpdatedAt ??
            staticMatch?.metadataUpdatedAt ??
            null,
        };
        resolvedMetadata[canonicalTitle] = mergedMeta;

        const needsMetadataRefresh =
          !firestoreMatch ||
          !posterUrl ||
          mergedMeta.tmdbId == null ||
          mergedMeta.rating == null ||
          isMetadataStale(mergedMeta.metadataUpdatedAt);

        if (needsMetadataRefresh) {
          pendingSync.push({
            title: canonicalTitle,
            originalTitle: mergedMeta.originalTitle ?? undefined,
            releaseYear: mergedMeta.releaseYear,
            number: mergedMeta.number ?? undefined,
            tmdbId: mergedMeta.tmdbId,
            existsInFirestore: Boolean(firestoreMatch),
            hasLocalPoster: Boolean(localPoster),
          });
        }
      };

      if (wikiResult && wikiResult.length > 0) {
        // Wikipedia is the source of truth for all Classiques d'animation Disney
        for (const wikiMovie of wikiResult) {
          const key = normalizeMovieTitle(wikiMovie.title);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);

          const firestoreMatch = firestoreByKey.get(key);
          const staticMatch = staticMoviesByKey.get(key);
          const canonicalTitle =
            firestoreMatch?.id ?? staticMatch?.title ?? wikiMovie.title;

          registerMovie(canonicalTitle, wikiMovie, staticMatch, firestoreMatch);
        }
      } else {
        // Offline / Wikipedia fallback: merge bundled catalog and Firestore
        for (const staticMovie of staticMovies) {
          const key = normalizeMovieTitle(staticMovie.title);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);

          const firestoreMatch = firestoreByKey.get(key);
          const canonicalTitle = firestoreMatch?.id ?? staticMovie.title;
          registerMovie(canonicalTitle, null, staticMovie, firestoreMatch);
        }

        for (const [key, firestoreRecord] of firestoreByKey.entries()) {
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          registerMovie(firestoreRecord.id, null, undefined, firestoreRecord);
        }
      }

      // Randomize initial order for the wheel
      resolvedMovies.sort(() => Math.random() - 0.5);

      setMovies(resolvedMovies);
      setFilteredMovies(resolvedMovies);
      setMovieImages(resolvedImages);
      setMovieMetadata(resolvedMetadata);
      setLoading(false);

      // Collect/refresh TMDB metadata in the background for missing or stale movies
      if (pendingSync.length > 0) {
        await runWithConcurrency(
          pendingSync,
          TMDB_CONCURRENCY,
          async (item) => {
            const tmdbMeta = await fetchTmdbMovieMetadata({
              title: item.title,
              originalTitle: item.originalTitle,
              releaseYear: item.releaseYear,
              tmdbId: item.tmdbId,
            });

            const updatedAt = new Date().toISOString();

            if (tmdbMeta && isMounted) {
              setMovieMetadata((prev) => ({
                ...prev,
                [item.title]: {
                  ...prev[item.title],
                  tmdbId: tmdbMeta.tmdbId,
                  rating: tmdbMeta.rating,
                  voteCount: tmdbMeta.voteCount,
                  releaseDate: tmdbMeta.releaseDate,
                  overview: tmdbMeta.overview,
                  posterPath:
                    tmdbMeta.posterPath ?? prev[item.title]?.posterPath ?? null,
                  metadataUpdatedAt: updatedAt,
                },
              }));

              if (!item.hasLocalPoster && tmdbMeta.posterPath) {
                setMovieImages((prev) => ({
                  ...prev,
                  [item.title]: tmdbMeta.posterPath!,
                }));
              }
            }

            const payload: Record<string, string | number> = {
              title: item.title,
            };
            if (!item.existsInFirestore) {
              payload.status = "Non vu";
            }
            if (item.originalTitle) {
              payload.originalTitle = item.originalTitle;
            }
            if (item.releaseYear) {
              payload.releaseYear = item.releaseYear;
            }
            if (item.number) {
              payload.number = item.number;
            }
            if (tmdbMeta) {
              payload.tmdbId = tmdbMeta.tmdbId;
              payload.metadataUpdatedAt = updatedAt;
              if (typeof tmdbMeta.rating === "number") {
                payload.rating = tmdbMeta.rating;
              }
              if (typeof tmdbMeta.voteCount === "number") {
                payload.voteCount = tmdbMeta.voteCount;
              }
              if (tmdbMeta.releaseDate) {
                payload.releaseDate = tmdbMeta.releaseDate;
              }
              if (tmdbMeta.overview) {
                payload.overview = tmdbMeta.overview;
              }
              if (tmdbMeta.posterPath) {
                payload.posterPath = tmdbMeta.posterPath;
              }
            }

            if (!item.existsInFirestore || tmdbMeta) {
              try {
                await setDoc(doc(db, "movies", item.title), payload, {
                  merge: true,
                });
              } catch (error) {
                console.error(
                  `Error syncing TMDB metadata for "${item.title}" to Firestore:`,
                  error
                );
              }
            }
          }
        );
      }
    };

    loadWatchedMovies();
    loadAndSyncMovies();

    return () => {
      isMounted = false;
    };
  }, []);

  const updateMovieStatus = async (movie: string, status: string) => {
    try {
      const movieRef = doc(db, "movies", movie);
      await setDoc(
        movieRef,
        {
          title: movie,
          status,
        },
        { merge: true }
      );
    } catch (error) {
      console.error("Error updating movie status:", error);
    }
  };

  const toggleWatched = async (movie: string) => {
    const newSet = new Set(watched);
    const isCurrentlyWatched = newSet.has(movie);

    if (isCurrentlyWatched) {
      newSet.delete(movie);
    } else {
      newSet.add(movie);
    }

    setWatched(newSet);

    await Promise.all([
      updateMovieStatus(movie, isCurrentlyWatched ? "Non vu" : "Vu"),
      setDoc(doc(db, "movies", "watched"), { movies: [...newSet] }).catch((e) =>
        console.error(e)
      ),
    ]);
  };

  const filterMovies = (query: string) => {
    const lowerQuery = query.toLowerCase();
    const filtered = movies.filter((movie) =>
      movie.toLowerCase().includes(lowerQuery)
    );
    setFilteredMovies(filtered);
  };

  return {
    movies,
    filteredMovies,
    watched,
    movieImages,
    movieMetadata,
    loading,
    setFilteredMovies,
    toggleWatched,
    filterMovies,
  };
}

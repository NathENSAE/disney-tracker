import { useEffect, useMemo, useRef, useState } from "react";
import WheelComponent from "@/components/custom/WheelComponent";
import { useMovies } from "@/hooks/useMovies";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  Search,
  Star,
} from "lucide-react";

type SortOption = "default" | "name" | "year" | "rating";
type SortDirection = "asc" | "desc";

const SORT_OPTIONS: Array<{
  value: SortOption;
  label: string;
  defaultDirection: SortDirection;
}> = [
  { value: "default", label: "Par défaut", defaultDirection: "asc" },
  { value: "name", label: "Nom", defaultDirection: "asc" },
  { value: "year", label: "Année", defaultDirection: "desc" },
  { value: "rating", label: "Note", defaultDirection: "desc" },
];

export default function Home() {
  const {
    movies,
    watched,
    movieImages,
    movieMetadata,
    loading,
    toggleWatched,
  } = useMovies();

  const [randomMovie, setRandomMovie] = useState<string | null>(null);
  const [isFinished, setIsFinished] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedFilter, setSelectedFilter] = useState<
    "all" | "watched" | "unwatched"
  >("all");
  const [sortBy, setSortBy] = useState<SortOption>("default");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [isSortMenuOpen, setIsSortMenuOpen] = useState(false);
  const [failedImages, setFailedImages] = useState<Set<string>>(new Set());
  const sortMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isSortMenuOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        sortMenuRef.current &&
        !sortMenuRef.current.contains(event.target as Node)
      ) {
        setIsSortMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsSortMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isSortMenuOpen]);

  const handleImageError = (movie: string) => {
    setFailedImages((prev) => {
      if (prev.has(movie)) return prev;
      const next = new Set(prev);
      next.add(movie);
      return next;
    });
  };

  const handleSelectSort = (option: SortOption) => {
    const config = SORT_OPTIONS.find((item) => item.value === option);
    setSortBy(option);
    setSortDirection(config?.defaultDirection ?? "asc");
    setIsSortMenuOpen(false);
  };

  const displayedMovies = useMemo(() => {
    const lowerQuery = searchQuery.trim().toLowerCase();

    const filtered = movies.filter((movie) => {
      if (selectedFilter === "watched" && !watched.has(movie)) return false;
      if (selectedFilter === "unwatched" && watched.has(movie)) return false;
      if (lowerQuery && !movie.toLowerCase().includes(lowerQuery)) return false;
      return true;
    });

    const directionMultiplier = sortDirection === "asc" ? 1 : -1;

    return [...filtered].sort((a, b) => {
      const metaA = movieMetadata[a];
      const metaB = movieMetadata[b];

      if (sortBy === "name") {
        return (
          a.localeCompare(b, "fr", { sensitivity: "base" }) *
          directionMultiplier
        );
      }

      if (sortBy === "year") {
        const yearA =
          metaA?.releaseYear ??
          (metaA?.releaseDate ? parseInt(metaA.releaseDate.slice(0, 4), 10) : null);
        const yearB =
          metaB?.releaseYear ??
          (metaB?.releaseDate ? parseInt(metaB.releaseDate.slice(0, 4), 10) : null);

        if (yearA == null && yearB == null) {
          return a.localeCompare(b, "fr", { sensitivity: "base" });
        }
        if (yearA == null) return 1;
        if (yearB == null) return -1;

        if (yearA !== yearB) {
          return (yearA - yearB) * directionMultiplier;
        }
        const dateA = metaA?.releaseDate ?? "";
        const dateB = metaB?.releaseDate ?? "";
        if (dateA && dateB && dateA !== dateB) {
          return dateA.localeCompare(dateB) * directionMultiplier;
        }
        const numA = metaA?.number ?? Number.MAX_SAFE_INTEGER;
        const numB = metaB?.number ?? Number.MAX_SAFE_INTEGER;
        if (numA !== numB) {
          return (numA - numB) * directionMultiplier;
        }
        return a.localeCompare(b, "fr", { sensitivity: "base" });
      }

      if (sortBy === "rating") {
        const ratingA =
          typeof metaA?.rating === "number" && metaA.rating > 0
            ? metaA.rating
            : null;
        const ratingB =
          typeof metaB?.rating === "number" && metaB.rating > 0
            ? metaB.rating
            : null;

        if (ratingA == null && ratingB == null) {
          return a.localeCompare(b, "fr", { sensitivity: "base" });
        }
        if (ratingA == null) return 1;
        if (ratingB == null) return -1;

        if (ratingA !== ratingB) {
          return (ratingA - ratingB) * directionMultiplier;
        }
        const votesA = metaA?.voteCount ?? 0;
        const votesB = metaB?.voteCount ?? 0;
        if (votesA !== votesB) {
          return (votesB - votesA);
        }
        return a.localeCompare(b, "fr", { sensitivity: "base" });
      }

      // Default: official Disney Animated Classics chronological number
      const numA = metaA?.number ?? null;
      const numB = metaB?.number ?? null;
      if (numA == null && numB == null) {
        return (
          a.localeCompare(b, "fr", { sensitivity: "base" }) *
          directionMultiplier
        );
      }
      if (numA == null) return 1;
      if (numB == null) return -1;
      if (numA !== numB) {
        return (numA - numB) * directionMultiplier;
      }
      return a.localeCompare(b, "fr", { sensitivity: "base" });
    });
  }, [movies, searchQuery, selectedFilter, watched, sortBy, sortDirection, movieMetadata]);

  const currentSortLabel =
    SORT_OPTIONS.find((item) => item.value === sortBy)?.label ?? "Par défaut";

  const spinSegments = movies.filter((movie) => !watched.has(movie));
  const wheelSegments = spinSegments.length > 0 ? spinSegments : ["Tout vu!"];
  const wheelColors = wheelSegments.map(
    (_, i) => `hsl(${(i / wheelSegments.length) * 360}, 70%, 50%)`
  );

  return (
    <div className="flex flex-col md:flex-row h-full min-h-screen gap-6 p-4 md:p-6">

      {/* Left Column: Movie List */}
      <div className="flex-1 flex flex-col space-y-4 h-full overflow-hidden order-2 md:order-1">

        {/* Stats & Tools */}
        <Card className="relative z-20 bg-card/50 backdrop-blur">
          <CardContent className="p-4 flex flex-col gap-4">
            <div className="flex justify-between items-center">
              <span className="text-sm font-medium text-muted-foreground">Progression</span>
              <span className="font-bold text-primary">
                {watched.size} / {movies.length} ({Math.round((watched.size / (movies.length || 1)) * 100)}%)
              </span>
            </div>
            <div className="h-2 w-full bg-secondary rounded-full overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-500"
                style={{ width: `${(watched.size / (movies.length || 1)) * 100}%` }}
              />
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Rechercher un film..."
                    className="pl-8"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                  />
                </div>
                <div className="flex items-center gap-1.5 justify-center sm:justify-end">
                  <div className="relative" ref={sortMenuRef}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 gap-1.5 cursor-pointer"
                      aria-haspopup="menu"
                      aria-expanded={isSortMenuOpen}
                      onClick={() => setIsSortMenuOpen((prev) => !prev)}
                    >
                      <ArrowUpDown className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>Trier : {currentSortLabel}</span>
                      <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                    </Button>
                    {isSortMenuOpen && (
                      <div
                        role="menu"
                        className="absolute right-0 mt-1.5 w-44 rounded-md border bg-popover p-1 text-popover-foreground shadow-lg z-30"
                      >
                        {SORT_OPTIONS.map((option) => (
                          <button
                            key={option.value}
                            type="button"
                            role="menuitemradio"
                            aria-checked={sortBy === option.value}
                            onClick={() => handleSelectSort(option.value)}
                            className={`flex w-full items-center justify-between rounded-sm px-2.5 py-1.5 text-sm transition-colors cursor-pointer ${
                              sortBy === option.value
                                ? "bg-accent text-accent-foreground font-medium"
                                : "hover:bg-accent/60"
                            }`}
                          >
                            <span>{option.label}</span>
                            {sortBy === option.value && (
                              <Check className="h-4 w-4 text-primary" />
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-9 w-9 cursor-pointer"
                    title={
                      sortDirection === "asc"
                        ? "Ordre croissant (cliquer pour inverser)"
                        : "Ordre décroissant (cliquer pour inverser)"
                    }
                    aria-label={
                      sortDirection === "asc"
                        ? "Ordre croissant"
                        : "Ordre décroissant"
                    }
                    onClick={() =>
                      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"))
                    }
                  >
                    {sortDirection === "asc" ? (
                      <ArrowUp className="h-4 w-4" />
                    ) : (
                      <ArrowDown className="h-4 w-4" />
                    )}
                  </Button>
                </div>
              </div>

              <div className="flex gap-2 flex-wrap justify-center sm:justify-start">
                <Badge
                  variant={selectedFilter === "all" ? "default" : "outline"}
                  className="cursor-pointer py-1.5 px-3 hover:bg-primary/90"
                  onClick={() => setSelectedFilter("all")}
                >
                  Tout
                </Badge>
                <Badge
                  variant={selectedFilter === "watched" ? "default" : "outline"}
                  className="cursor-pointer py-1.5 px-3 hover:bg-primary/90"
                  onClick={() => setSelectedFilter("watched")}
                >
                  Vu
                </Badge>
                <Badge
                  variant={selectedFilter === "unwatched" ? "default" : "outline"}
                  className="cursor-pointer py-1.5 px-3 hover:bg-primary/90"
                  onClick={() => setSelectedFilter("unwatched")}
                >
                  Pas vu
                </Badge>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Scrollable Movie Grid */}
        <div className="flex-1 overflow-y-auto pr-2">
          <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-3 md:gap-4 pb-20">
            {displayedMovies.map((movie) => (
              <Card
                key={movie}
                className={`overflow-hidden transition-all duration-300 hover:shadow-lg ${
                  watched.has(movie)
                    ? "opacity-60 grayscale hover:grayscale-0 hover:opacity-100"
                    : ""
                }`}
              >
                <div className="relative aspect-[2/3] w-full bg-secondary/30">
                  {movieImages[movie] && !failedImages.has(movie) ? (
                    <img
                      src={movieImages[movie]}
                      alt={movie}
                      className="h-full w-full object-cover transition-transform duration-500 hover:scale-105"
                      loading="lazy"
                      onError={() => handleImageError(movie)}
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center text-muted-foreground p-4 text-center text-sm">
                      {movie}
                    </div>
                  )}
                  {typeof movieMetadata[movie]?.rating === "number" &&
                    movieMetadata[movie].rating > 0 && (
                      <div
                        className="absolute top-2 left-2"
                        title={
                          movieMetadata[movie]?.voteCount
                            ? `Note TMDB : ${movieMetadata[movie].rating.toFixed(1)}/10 (${movieMetadata[movie].voteCount.toLocaleString("fr-FR")} votes)`
                            : `Note TMDB : ${movieMetadata[movie].rating.toFixed(1)}/10`
                        }
                      >
                        <Badge
                          variant="secondary"
                          className="bg-black/75 text-white hover:bg-black/85 backdrop-blur-sm border-white/10 gap-1 px-2"
                        >
                          <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                          <span>{movieMetadata[movie].rating.toFixed(1)}</span>
                        </Badge>
                      </div>
                    )}
                  <div className="absolute top-2 right-2">
                    <Badge variant={watched.has(movie) ? "secondary" : "default"}>
                      {watched.has(movie) ? "Vu" : "À voir"}
                    </Badge>
                  </div>
                </div>
                <CardFooter className="p-2 md:p-3 bg-card/90">
                  <div className="flex w-full items-center justify-between gap-2">
                    <span
                      className="text-xs md:text-sm font-medium truncate flex-1"
                      title={
                        movieMetadata[movie]?.releaseYear
                          ? `${movie} (${movieMetadata[movie].releaseYear})`
                          : movie
                      }
                    >
                      {movie}
                    </span>
                    <button
                      onClick={() => toggleWatched(movie)}
                      className={`h-6 w-6 rounded-full border flex items-center justify-center transition-colors ${
                        watched.has(movie)
                          ? "bg-primary border-primary text-primary-foreground"
                          : "border-input hover:bg-secondary"
                      }`}
                    >
                      {watched.has(movie) && "✓"}
                    </button>
                  </div>
                </CardFooter>
              </Card>
            ))}
          </div>
          {displayedMovies.length === 0 && !loading && (
            <div className="text-center py-20 text-muted-foreground">
              Aucun film trouvé.
            </div>
          )}
        </div>
      </div>

      {/* Right Column (Now Order 2): Wheel & Random Result */}
      <div className="flex-none md:flex-1 flex flex-col items-center justify-start space-y-6 order-1 md:order-2">
        <h1 className="text-3xl md:text-4xl font-bold bg-gradient-to-r from-blue-400 to-purple-600 bg-clip-text text-transparent text-center mt-8 md:mt-0">
          Disney Tracker
        </h1>

        <div className="relative w-full max-w-[500px] flex justify-center py-4 md:py-8">
          {/* Wheel Container */}
          {loading ? (
            <div className="flex items-center justify-center h-64">
              <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary"></div>
            </div>
          ) : (
            spinSegments.length > 0 ? (
              <div className="scale-90 md:scale-100 transition-transform">
                <WheelComponent
                  segments={wheelSegments}
                  segColors={wheelColors}
                  winningSegment={""}
                  onFinished={(segment) => {
                    setRandomMovie(segment);
                    setIsFinished(true);
                  }}
                  buttonText="SPIN"
                  size={window.innerWidth < 768 ? 200 : 250}
                  fontSize="0.8em"
                  wordcut={30}
                  upDuration={100}
                  downDuration={600}
                  isOnlyOnce={false}
                />
              </div>
            ) : (
              <div className="text-xl text-muted-foreground">Félicitations ! Vous avez tout vu !</div>
            )
          )}
        </div>

        {/* Winner Display */}
        {isFinished && randomMovie && (
          <Card className="w-full max-w-sm border-primary/50 shadow-lg shadow-primary/10 animate-in fade-in zoom-in duration-500">
            <CardContent className="flex flex-col items-center p-6 text-center space-y-4">
              <h2 className="text-2xl font-bold text-foreground">C'est parti pour...</h2>
              <div className="text-xl font-semibold text-primary">{randomMovie}</div>
              {typeof movieMetadata[randomMovie]?.rating === "number" &&
                movieMetadata[randomMovie].rating > 0 && (
                  <Badge
                    variant="secondary"
                    className="gap-1.5 px-2.5 py-1 text-sm"
                  >
                    <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                    <span>{movieMetadata[randomMovie].rating.toFixed(1)} / 10</span>
                  </Badge>
                )}
              {movieImages[randomMovie] && !failedImages.has(randomMovie) && (
                <a
                  href={`https://www.google.com/search?q=Disney+plus+${encodeURIComponent(
                    randomMovie
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:scale-105 transition-transform duration-300"
                >
                  <img
                    src={movieImages[randomMovie]}
                    alt={randomMovie}
                    className="rounded-lg shadow-md w-48 object-cover"
                    onError={() => handleImageError(randomMovie)}
                  />
                </a>
              )}
            </CardContent>
          </Card>
        )}
      </div>

    </div>
  );
}

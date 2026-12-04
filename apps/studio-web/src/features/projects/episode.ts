const EPISODE_SUFFIX = /^(.*?)(\s*[–—-]?\s*)(Tập|Episode|Ep\.?)\s*(\d+)\s*$/iu;

/** The suggested name of the next episode: "X – Tập 3" after "X – Tập 2", else "X – Tập 2". */
export function nextEpisodeName(name: string, episodeWord: string): string {
  const trimmed = name.trim();
  const match = EPISODE_SUFFIX.exec(trimmed);
  if (match) {
    const [, base, separator, word, number] = match;
    return `${base}${separator}${word} ${Number(number) + 1}`;
  }
  return `${trimmed} – ${episodeWord} 2`;
}

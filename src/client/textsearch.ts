export interface SearchHit {
  path: string;
  line: number;
  column: number;
  text: string;
  length: number;
}

/** Plain, case-insensitive search over every text file. */
export function searchFiles(files: Iterable<[string, string]>, query: string, limit = 300): SearchHit[] {
  const hits: SearchHit[] = [];
  const needle = query.toLowerCase();
  if (needle.length < 2) return hits;
  for (const [path, content] of files) {
    const lines = content.split('\n');
    for (let i = 0; i < lines.length && hits.length < limit; i++) {
      const column = lines[i].toLowerCase().indexOf(needle);
      if (column >= 0) hits.push({ path, line: i + 1, column, text: lines[i], length: query.length });
    }
  }
  return hits;
}

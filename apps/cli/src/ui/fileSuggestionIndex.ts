/** Build once for the current permitted path snapshot; search on every keystroke.
 * Reference fileSuggestions.ts separates path indexing from queries. */
export class FileSuggestionIndex {
  private readonly candidates: readonly { path: string; lower: string }[];

  constructor(files: readonly string[]) {
    const candidates = new Set<string>();
    for (const name of files) {
      if (!name || /[\x00-\x1f\x7f-\x9f"]/.test(name)) continue;
      candidates.add(name);
      const parts = name.split('/');
      for (let n = 1; n < parts.length; n++) candidates.add(parts.slice(0,n).join('/') + '/');
    }
    this.candidates = [...candidates].map(path => ({path, lower:path.toLowerCase()}));
  }

  search(query: string): string[] {
    const search = query.toLowerCase();
    const score = (lower: string) => {
      if (lower === search) return 0;
      if (lower.startsWith(search)) return 1;
      if (lower.includes(search)) return 2;
      let cursor = 0;
      for (const char of lower) if (char === search[cursor]) cursor++;
      return cursor === search.length ? 3 : 4;
    };
    return this.candidates.map(candidate => ({path:candidate.path,rank:score(candidate.lower)}))
      .filter(x=>x.rank<4).sort((a,b)=>a.rank-b.rank||a.path.localeCompare(b.path))
      .slice(0,20).map(x=>x.path);
  }
}

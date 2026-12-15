import { FileIndex, type SearchResult } from '../../utils/fileIndex/index.js';

/** Ocean host adapter. Only live policy-filtered paths enter the reference
 * Nucleo-style index. Restore trailing slashes for directory completion,
 * because the reference index's empty-query cache returns bare segments. */
export class FileSuggestionIndex {
  private readonly engine = new FileIndex();
  private readonly paths: string[];
  private readonly directories = new Set<string>();

  constructor(files: readonly string[], deferBuild = false) {
    const candidates = new Set<string>();
    for (const name of files) {
      if (!name || /[\x00-\x1f\x7f-\x9f"]/.test(name)) continue;
      candidates.add(name);
      if (name.endsWith('/')) this.directories.add(name);
      const parts = name.split('/');
      for (let n = 1; n < parts.length; n++) {
        const directory = parts.slice(0,n).join('/') + '/';
        candidates.add(directory);
        this.directories.add(directory);
      }
    }
    this.paths = [...candidates];
    if (!deferBuild) this.engine.loadFromFileList(this.paths);
  }

  static progressive(files: readonly string[]) {
    const index = new FileSuggestionIndex(files,true);
    const {queryable,done} = index.engine.loadFromFileListAsync(index.paths);
    return {index,queryable,done};
  }

  searchWithScores(query: string, limit = 20): SearchResult[] {
    // The reference file suggestion path strips the current-directory prefix.
    const normalized = query === '.' ? '' : query.replace(/^\.[/\\]/,'');
    return this.engine.search(normalized,limit).map(result => {
      const directory = result.path + '/';
      return !normalized && this.directories.has(directory)
        ? {...result,path:directory} : result;
    });
  }

  search(query: string): string[] {
    return this.searchWithScores(query).map(item=>item.path);
  }
}

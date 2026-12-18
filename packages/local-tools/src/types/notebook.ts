/**
 * Ocean reconstruction, not recovered Anthropic source.
 * Evidence: restored-src/src/utils/notebook.ts,
 * tools/NotebookEditTool/NotebookEditTool.ts and
 * components/permissions/NotebookEditPermissionRequest/NotebookEditToolDiff.tsx.
 * These declarations emit no runtime code.
 */
export type NotebookCellType = 'code' | 'markdown' | 'raw';
export type NotebookText = string | string[];
export type NotebookCellOutput =
  | { output_type: 'stream'; name?: string; text?: NotebookText }
  | { output_type: 'execute_result' | 'display_data'; data?: Record<string, unknown> & { 'text/plain'?: NotebookText }; metadata?: Record<string, unknown>; execution_count?: number | null }
  | { output_type: 'error'; ename: string; evalue: string; traceback: string[] };

// A mutable cell is intentional: the recovered edit tool changes cell_type,
// source, outputs and execution_count on the same object.
export interface NotebookCell {
  id?: string;
  cell_type: NotebookCellType;
  source: NotebookText;
  metadata: Record<string, unknown>;
  execution_count?: number | null;
  outputs?: NotebookCellOutput[];
  attachments?: Record<string, unknown>;
}
export interface NotebookContent {
  cells: NotebookCell[];
  metadata: Record<string, unknown> & { language_info?: { name?: string } };
  nbformat: number;
  nbformat_minor: number;
}
export interface NotebookOutputImage {
  image_data: string;
  media_type: 'image/png' | 'image/jpeg';
}
export interface NotebookCellSourceOutput {
  output_type: NotebookCellOutput['output_type'];
  text?: string;
  image?: NotebookOutputImage;
}
export interface NotebookCellSource {
  cellType: NotebookCellType;
  source: string;
  cell_id: string;
  execution_count?: number;
  language?: string;
  outputs?: Array<NotebookCellSourceOutput | undefined>;
}

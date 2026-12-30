import { execFile } from 'node:child_process'
import { existsSync, accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'

const execute = promisify(execFile)

const editors = [
  { id: 'vscode', name: 'Visual Studio Code', mac: 'Visual Studio Code.app', win: 'Microsoft VS Code', command: 'code' },
  { id: 'cursor', name: 'Cursor', mac: 'Cursor.app', win: 'Cursor', command: 'cursor' },
  { id: 'zed', name: 'Zed', mac: 'Zed.app', win: 'Zed', command: 'zed' },
] as const

export type ExternalEditorId = typeof editors[number]['id']

function editorTarget(editor: typeof editors[number]): string | undefined {
  if (process.platform === 'darwin') {
    return ['/Applications', join(homedir(), 'Applications')]
      .map(dir => join(dir, editor.mac)).find(path => existsSync(path))
  }
  if (process.platform === 'win32') {
    const roots = [process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs'),
      process.env.ProgramFiles].filter((root): root is string => Boolean(root))
    const executable = editor.id === 'vscode' ? 'Code.exe' : editor.id === 'cursor' ? 'Cursor.exe' : 'Zed.exe'
    return roots.map(root => join(root, editor.win, executable)).find(path => existsSync(path))
  }
  return (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, editor.command))
    .find(path => {
      try { accessSync(path, constants.X_OK); return true } catch { return false }
    })
}

export function listExternalEditors() {
  return editors.filter(editor => editorTarget(editor)).map(({ id, name }) => ({ id, name }))
}

export async function openInExternalEditor(id: unknown, path: string): Promise<void> {
  const editor = editors.find(candidate => candidate.id === id)
  const target = editor && editorTarget(editor)
  if (!target) throw new Error('The selected editor is not installed.')
  if (process.platform === 'darwin') await execute('/usr/bin/open', ['-a', target, '--', path])
  else await execute(target, [path])
}

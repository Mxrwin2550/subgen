/** True on macOS, where shortcuts use ⌘ instead of Ctrl. */
export const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent)

/** The platform's command modifier: ⌘ on macOS, Ctrl elsewhere. */
export const isCommandKey = (e: KeyboardEvent | MouseEvent) => (isMac ? e.metaKey : e.ctrlKey)

/** Shortcut labels, e.g. shortcut('Z') → "⌘Z" on macOS, "Ctrl+Z" on Windows. */
export const shortcut = (key: string, shift = false) =>
  isMac ? `${shift ? '⇧' : ''}⌘${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`

/** Joins a folder and file name with the separator the folder already uses. */
export const joinPath = (folder: string, name: string) =>
  folder ? `${folder}${folder.includes('\\') ? '\\' : '/'}${name}` : name

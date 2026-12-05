/** Copies text with the clipboard API, else through a hidden field and `copy`; says whether it worked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await window.navigator.clipboard.writeText(text)
    return true
  } catch {
    const field = document.createElement('textarea')
    const active = document.activeElement as HTMLElement | null
    try {
      field.value = text
      field.style.cssText = 'position:fixed;left:-9999px'
      document.body.appendChild(field)
      field.select()
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      field.remove()
      active?.focus()
    }
  }
}

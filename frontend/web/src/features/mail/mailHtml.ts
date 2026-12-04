import createDOMPurify from 'dompurify'
import type { MailMessage } from './mailApi'

/**
 * The formatted text of the new-message window (owner, 4 Dec 2026: bold, colour, lists and links while writing).
 * Whatever goes into the writing box (a saved draft, something pasted from a web page or Word) is first cut down
 * to plain formatting: no scripts, pictures, frames or styles that could run or load anything in the app.
 */
const TAGS = [
  'a', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'span', 'font', 'div', 'p', 'br', 'ul', 'ol', 'li',
  'blockquote', 'h1', 'h2', 'h3', 'h4', 'pre', 'code', 'sub', 'sup', 'hr', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
]
const ATTRS = ['href', 'style', 'color', 'align', 'colspan', 'rowspan', 'border', 'cellpadding', 'cellspacing']
const STYLES = ['color', 'background-color', 'font-weight', 'font-style', 'text-decoration', 'text-decoration-line', 'text-align']

// An instance of its own, so the style rule below never touches another screen's use of the library.
const purifier = createDOMPurify(window)
purifier.addHook('afterSanitizeAttributes', (node) => {
  if (!(node instanceof HTMLElement) || !node.hasAttribute('style')) return
  const kept: string[] = []
  for (const name of STYLES) {
    const value = node.style.getPropertyValue(name).trim()
    if (value && value.length < 80 && !/url|expression|[\\;{}<>]/i.test(value)) kept.push(`${name}: ${value}`)
  }
  if (kept.length) node.setAttribute('style', kept.join('; '))
  else node.removeAttribute('style')
})

export function cleanComposeHtml(html: string): string {
  return purifier.sanitize(html, {
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ATTRS,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    // The library tests every attribute's value with this, not only links: a web, mail or phone address, or a
    // value that is no address at all (a colour, an alignment).
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
  })
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

/** Plain text as the writing box holds it: one block per line. */
export function textToComposeHtml(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `<div>${line ? escapeHtml(line) : '<br>'}</div>`)
    .join('')
}

/** What a new message starts with: an empty first line, then the signature. */
export function signatureHtml(signature: string | null | undefined): string {
  const text = (signature ?? '').trim()
  return text ? `<div><br></div><div><br></div>${textToComposeHtml(text)}` : '<div><br></div>'
}

/** A link the user typed, as an address a mail can carry; '' when it is not one. */
export function linkHref(raw: string): string {
  const text = raw.trim()
  if (!text || /\s/.test(text)) return ''
  if (/^(https?:|mailto:|tel:)/i.test(text)) return text
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return `mailto:${text}`
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return ''
  return `https://${text}`
}

export { escapeHtml as escapeComposeHtml }

/**
 * The writing-box content of a saved draft. A draft saved from here carries its own part marked (so the quoted
 * mail below it is not taken twice); a draft from Zoho or the phone opens with its formatting cleaned.
 */
export function draftBodyHtml(draft: MailMessage): string {
  const plain = () => textToComposeHtml(draft.text.replace(/\n+$/, ''))
  if (!draft.html) return plain()
  const own = new DOMParser().parseFromString(draft.html, 'text/html').body.firstElementChild
  if (own?.id === 'qe-compose-body') return cleanComposeHtml(own.innerHTML)
  // A reply saved here before formatting existed: its text part is the user's own words.
  if (draft.quote) return plain()
  return cleanComposeHtml(draft.html.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? draft.html)
}

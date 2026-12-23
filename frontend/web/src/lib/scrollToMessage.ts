/** Ref for an error line at the top of a long form: brings it into view when it appears. */
export function scrollToMessage(node: HTMLElement | null): void {
  node?.scrollIntoView({ block: 'center' })
}

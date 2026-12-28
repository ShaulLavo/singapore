/** Search over Pagefind's index of the static pages, loaded on first use. */
type PagefindResult = {
  readonly url: string
  readonly excerpt: string
  readonly meta: { readonly title?: string }
  readonly anchors: readonly { readonly element: string; readonly text?: string }[]
}
type Pagefind = {
  options(options: { ranking: { pageLength: number } }): Promise<void>
  debouncedSearch(
    query: string,
    options: object,
    delay: number,
  ): Promise<{ results: { data(): Promise<PagefindResult> }[] } | null>
}

const base = import.meta.env.BASE_URL
let pagefind: Promise<Pagefind> | null = null
let dialog: HTMLDialogElement | null = null

async function loadPagefind(): Promise<Pagefind> {
  const index = (await import(/* @vite-ignore */ `${base}pagefind/pagefind.js`)) as Pagefind
  // A long guide with code examples should still rank for its own headings.
  await index.options({ ranking: { pageLength: 0.25 } })
  return index
}

function headingMatch(page: PagefindResult, query: string): number {
  if (page.meta.title?.trim().toLowerCase() === query) return 2
  return Number(
    page.anchors.some(
      (anchor) => /^h[1-6]$/i.test(anchor.element) && anchor.text?.trim().toLowerCase() === query,
    ),
  )
}

function createDialog() {
  const element = document.createElement('dialog')
  element.className = 'search'
  element.setAttribute('aria-label', 'Search the docs')
  element.innerHTML =
    '<input type="search" placeholder="Search docs" aria-label="Search docs"><ol aria-live="polite"></ol>'
  document.body.append(element)
  const input = element.querySelector('input')!
  const list = element.querySelector('ol')!
  element.addEventListener('click', (event) => {
    if (event.target === element) element.close()
  })
  const showResults = async () => {
    pagefind ??= loadPagefind()
    const query = input.value.trim()
    const search = await (await pagefind).debouncedSearch(query, {}, 120)
    if (!search) return
    const results = await Promise.all(search.results.slice(0, 8).map((result) => result.data()))
    if (input.value.trim() !== query) return
    // Keep exact section matches ahead of passing mentions as guides grow.
    const term = query.toLowerCase()
    results.sort((left, right) => headingMatch(right, term) - headingMatch(left, term))
    list.replaceChildren(
      ...results.map((data) => {
        const item = document.createElement('li')
        const link = document.createElement('a')
        link.href = data.url
        const title = document.createElement('b')
        title.textContent = data.meta.title ?? data.url
        const excerpt = document.createElement('span')
        // Pagefind escapes page text and marks matches with <mark>.
        excerpt.innerHTML = data.excerpt
        link.append(title, excerpt)
        item.append(link)
        return item
      }),
    )
    if (query && !results.length) {
      const empty = document.createElement('li')
      empty.className = 'empty'
      empty.textContent = 'No matches'
      list.replaceChildren(empty)
    }
    list.dataset.query = query
  }
  input.addEventListener('input', () => {
    showResults().catch((error: unknown) => console.error('Search failed', error))
  })
  return element
}

export function setUpSearch(): void {
  const open = () => {
    dialog ??= createDialog()
    dialog.showModal()
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('.search-open')) {
    button.hidden = false
    button.addEventListener('click', open)
  }
  window.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target as Element | null
    if (target?.closest?.('input, textarea, [contenteditable], .editor')) return
    event.preventDefault()
    open()
  })
}

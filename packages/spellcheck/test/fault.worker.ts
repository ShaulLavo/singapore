globalThis.addEventListener('message', (event) => {
  if (event.data === 'crash') throw new Error('Spellcheck test crash')
})

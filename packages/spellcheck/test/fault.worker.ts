globalThis.addEventListener('message', (event) => {
  if (event.data === 'crash') throw new Error('Spellcheck test crash')
  if (event.data === 'dictionary-error') {
    globalThis.postMessage({ type: 'dictionary-error', message: 'Dictionary test failure' })
  }
})

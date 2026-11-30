import '@shaulavo/workbench/reset.css'
import './demo/demo.css'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { DemoApp } from './demo/DemoApp.tsx'

const container = document.getElementById('app')
if (!container) {
  throw new Error('Missing #app mount root')
}

createRoot(container).render(createElement(DemoApp))

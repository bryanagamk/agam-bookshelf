// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { twMerge } from 'tailwind-merge'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { cn } from './utils'

const SRC = join(import.meta.dirname, '..')

/** Setiap kata di dalam string di kode aplikasi: semua kelas Tailwind, dan banyak yang bukan. */
function wordsInStrings(): string[] {
  const words = new Set<string>()
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
    (name) =>
      /\.tsx?$/.test(name) &&
      !/\.test\.tsx?$|^mocks\/|^app\/dev\/|^api\/schema\.ts$|^lib\/class-groups\.ts$/.test(name),
  )
  for (const name of files) {
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node))
        node.text.split(/\s+/).forEach((word) => word && words.add(word))
      ts.forEachChild(node, visit)
    }
    visit(ts.createSourceFile(name, readFileSync(join(SRC, name), 'utf8'), ts.ScriptTarget.Latest))
  }
  return [...words]
}

/** `hover:bg-card` → `bg-card`: awalannya ditangani tailwind-merge sendiri. */
function withoutVariants(word: string): string {
  let depth = 0
  let start = 0
  for (let i = 0; i < word.length; i++) {
    if ('[('.includes(word[i])) depth++
    else if ('])'.includes(word[i])) depth--
    else if (word[i] === ':' && depth === 0) start = i + 1
  }
  return word.slice(start)
}

it('merges every class of the app like the full tailwind-merge', () => {
  const words = [...new Set(wordsInStrings().map(withoutVariants))].filter(Boolean)
  const twice = (word: string) => `${word} ${word}`
  // Tidak dikenal: tambahkan kelompoknya di class-groups.ts.
  expect(words.filter((word) => cn(twice(word)) !== twMerge(twice(word)))).toEqual([])

  const classes = words.filter((word) => twMerge(twice(word)) === word)
  expect(classes.length).toBeGreaterThan(500)
  // Hasil gabungan hanya bergantung pada pasangannya, jadi semua pasangan mencakup semua daftar.
  const different: string[] = []
  for (const first of classes)
    for (const second of classes) {
      const pair = `${first} ${second}`
      if (cn(pair) !== twMerge(pair)) different.push(pair)
    }
  expect(different.slice(0, 20)).toEqual([])
})

it('keeps the variants apart and lets the later class win', () => {
  for (const list of [
    'px-2 hover:px-3 p-4 hover:p-1',
    'text-sm/6 leading-5 text-lg',
    'data-[state=open]:*:p-2 *:data-[state=open]:p-3 p-1! p-2!',
    'border border-t-2 border-input border-x-0 border-0',
    'relative p-4 mt-2 overflow-x-auto sr-only not-sr-only',
    'inset-0 top-2 inset-x-3 right-1 inset-y-0',
    'scroll-mt-4 scroll-my-1 my-2 mt-1 m-3 rounded-t-lg rounded-md',
    'text-[11cqw] text-[#123456] font-[600] font-mono bg-[url(/a.png)] bg-card/50',
    'shadow-[0_0_0_1px_red] shadow-red-500 ring-2 ring-primary ring-offset-2 ring-offset-card',
  ])
    expect(cn(list)).toBe(twMerge(list))
})

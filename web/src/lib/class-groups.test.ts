// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { twMerge } from 'tailwind-merge'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { cn } from './utils'

const SRC = join(import.meta.dirname, '..')

/** Setiap kata di dalam string dan nama properti (`cn({ italic: a })`) di kode aplikasi: semua kelas Tailwind, dan banyak yang bukan. */
function wordsInCode(): string[] {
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
      else if (isPropertyName(node)) words.add(node.text)
      ts.forEachChild(node, visit)
    }
    visit(ts.createSourceFile(name, readFileSync(join(SRC, name), 'utf8'), ts.ScriptTarget.Latest, true))
  }
  return [...words]
}

/** Yang tanpa kutip; yang berkutip sudah terhitung sebagai string. */
const isPropertyName = (node: ts.Node): node is ts.Identifier =>
  ts.isIdentifier(node) &&
  (ts.isPropertyAssignment(node.parent) || ts.isShorthandPropertyAssignment(node.parent)) &&
  node.parent.name === node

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

/**
 * Satu kelas dari setiap kelompok yang saling menggantikan. Kelas yang menggantikan wakilnya, dan digantikan
 * olehnya, ada di kelompok yang sama: tabrakannya dengan kelompok lain juga sama. Yang berakhiran `/…`
 * menggantikan lebih banyak, jadi mewakili dirinya sendiri.
 */
function onePerGroup(classes: string[], merge: (list: string) => string): string[] {
  const found: string[] = []
  for (const word of classes) {
    const isKnown = found.some(
      (other) => merge(`${word} ${other}`) === other && merge(`${other} ${word}`) === word,
    )
    if (!isKnown || word.includes('/')) found.push(word)
  }
  return found
}

it('merges every class of the app like the full tailwind-merge', () => {
  const words = [...new Set(wordsInCode().map(withoutVariants))].filter(Boolean)
  const twice = (word: string) => `${word} ${word}`
  // Tidak dikenal: tambahkan kelompoknya di class-groups.ts.
  expect(words.filter((word) => cn(twice(word)) !== twMerge(twice(word)))).toEqual([])

  const classes = words.filter((word) => twMerge(twice(word)) === word)
  expect(classes.length).toBeGreaterThan(500)
  // Setiap kelas ada di kelompok yang sama di keduanya …
  const groups = onePerGroup(classes, twMerge)
  expect(onePerGroup(classes, cn)).toEqual(groups)
  expect(groups.length).toBeGreaterThan(100)
  // … dan hasil gabungan hanya bergantung pada pasangannya, jadi semua pasangan mencakup semua daftar.
  const different: string[] = []
  for (const first of groups)
    for (const second of groups) {
      const pair = `${first} ${second}`
      if (cn(pair) !== twMerge(pair)) different.push(pair)
    }
  expect(different.slice(0, 20)).toEqual([])
})

it('reads classes that are the name of a property', () => {
  const file = ts.createSourceFile(
    'a.ts',
    "cn({ italic: a, underline, 'font-bold': b, [c]: d })",
    ts.ScriptTarget.Latest,
    true,
  )
  const names: string[] = []
  const visit = (node: ts.Node) => {
    if (isPropertyName(node)) names.push(node.text)
    ts.forEachChild(node, visit)
  }
  visit(file)
  expect(names).toEqual(['italic', 'underline'])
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
    'snap-x snap-mandatory snap-start snap-always snap-y scroll-px-4 scroll-pl-2 scroll-px-1',
    'text-[11cqw] text-[#123456] font-[600] font-mono bg-[url(/a.png)] bg-card/50',
    'shadow-[0_0_0_1px_red] shadow-red-500 ring-2 ring-primary ring-offset-2 ring-offset-card',
  ])
    expect(cn(list)).toBe(twMerge(list))
})

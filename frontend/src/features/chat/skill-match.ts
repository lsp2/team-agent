import type { Skill } from './api'

export type SlashTerm = { from: number; to: number; query: string }

export function slashTerm(text: string, caret: number): SlashTerm | null {
  const before = text.slice(0, caret)
  const match = /(?:^|[\s（(])\/([^/\n\r]*)$/u.exec(before)
  if (!match) return null
  return { from: caret - match[1].length - 1, to: caret, query: match[1] }
}

export function referenceTerm(text: string, caret: number): SlashTerm | null {
  const match = /(?:^|[\s（(])@([^@/\n\r]*)$/u.exec(text.slice(0, caret))
  if (!match) return null
  return { from: caret - match[1].length - 1, to: caret, query: match[1] }
}

export function matchNames<T extends Skill>(skills: T[], query: string) {
  const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase().replace(/[\s_-]+/gu, '')
  const term = normalize(query)
  if (!term) return skills
  return skills.flatMap((skill) => {
    const name = normalize(skill.name)
    if (name.startsWith(term)) return [{ skill, rank: 0 }]
    if (name.includes(term)) return [{ skill, rank: 1 }]
    let index = 0
    for (const char of term) {
      const found = name.indexOf(char, index)
      if (found < 0) return []
      index = found + char.length
    }
    return [{ skill, rank: 2 }]
  }).sort((a, b) => a.rank - b.rank).map(({ skill }) => skill)
}

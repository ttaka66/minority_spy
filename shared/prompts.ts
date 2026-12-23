export const categories = ['career', 'development', 'dilemma', 'values', 'daily', 'humor'] as const
export type Category = typeof categories[number]

export type Prompt = {
  id: string
  category: Category | 'tutorial'
  question: string
  options: readonly [string, string]
  emoji: readonly [string, string]
}

export type CatalogPrompt = Prompt & { category: Category; theme: string }

export const redBlue: Prompt = {
  id: 'tutorial-red-blue',
  category: 'tutorial',
  question: 'RED / BLUE',
  options: ['RED', 'BLUE'],
  emoji: ['🔴', '🔵'],
}

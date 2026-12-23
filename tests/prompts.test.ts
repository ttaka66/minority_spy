import { describe, expect, it } from 'vitest'
import { catalog } from '../data/prompts.js'
import { categories } from '../shared/prompts.js'

describe('prompt catalog', () => {
  it('has 120 valid, unique prompts in the requested proportions', () => {
    const expected = [18, 30, 24, 18, 12, 18]
    expect(categories.map(category => catalog.filter(prompt => prompt.category === category).length)).toEqual(expected)
    expect(catalog).toHaveLength(120)
    expect(new Set(catalog.map(prompt => prompt.id)).size).toBe(catalog.length)
    expect(new Set(catalog.map(prompt => prompt.question)).size).toBe(catalog.length)
    expect(new Set(catalog.map(prompt => [...prompt.options].sort().join('|'))).size).toBe(catalog.length)
    for (const prompt of catalog) {
      expect(prompt.id).toMatch(/^[a-z]+(?:-[a-z]+)*$/)
      expect(prompt.theme.trim()).toBeTruthy()
      expect(prompt.question.trim()).toBeTruthy()
      expect(prompt.options).toHaveLength(2)
      expect(prompt.emoji).toHaveLength(2)
      expect(new Set(prompt.options).size).toBe(2)
      expect(prompt.options.every(option => option.trim().length > 0)).toBe(true)
      expect(prompt.emoji.every(emoji => /\p{Extended_Pictographic}/u.test(emoji))).toBe(true)
    }
  })
})

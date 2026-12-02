import { useId } from 'react'

/** Screen-reader wiring of a type-ahead box (the Watchlist's and Compare's "add" boxes): the input is a combobox,
    the suggestions a listbox, and the highlighted suggestion is announced while the arrow keys move. */
export function useCombo(open: boolean, at: number, n: number) {
  const id = useId()
  const shown = open && n > 0
  return {
    input: {
      role: 'combobox' as const,
      'aria-expanded': shown,
      'aria-controls': id,
      'aria-autocomplete': 'list' as const,
      'aria-activedescendant': shown ? `${id}-${at}` : undefined,
    },
    list: { id, role: 'listbox' as const },
    option: (i: number) => ({ id: `${id}-${i}`, role: 'option' as const, 'aria-selected': i === at, tabIndex: -1 }),
  }
}

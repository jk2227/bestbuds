import { useId, useLayoutEffect, useRef, useState } from 'react'
import * as api from '../lib/api'
import { mentionQuery } from '../lib/mentions'
import Avatar from './Avatar'

const SHOWN = 6

// A text input that suggests people after "@". Calls onPeople with everyone who can
// be mentioned on the post, and onPick with the ones chosen from the list.
export default function MentionInput({
  postId,
  value,
  onChange,
  people,
  onPeople,
  onPick,
  ...rest
}) {
  const [query, setQuery] = useState(null) // text after "@", or null when not mentioning
  const [active, setActive] = useState(0)
  const input = useRef(null)
  const loading = useRef(false)
  const listId = useId()

  // Put the caret after a picked name as part of the same update. Any later and it
  // would jump while the next letters are being typed.
  const caretAfterPick = useRef(null)
  useLayoutEffect(() => {
    if (caretAfterPick.current === null) return
    input.current.setSelectionRange(caretAfterPick.current, caretAfterPick.current)
    caretAfterPick.current = null
  }, [value])

  const matches =
    query === null
      ? []
      : (people ?? []).filter((p) => p.name.toLowerCase().includes(query)).slice(0, SHOWN)
  const open = matches.length > 0

  const update = (text, caret) => {
    onChange(text)
    setQuery(
      mentionQuery(
        text,
        caret,
        (people ?? []).map((p) => p.name),
      ),
    )
    setActive(0)
    if (!people && !loading.current && text.includes('@')) {
      loading.current = true
      api
        .listMentionable(postId)
        .then(onPeople, console.error) // mentioning is optional; the comment still works
        .finally(() => (loading.current = false))
    }
  }

  const pick = (person) => {
    const caret = input.current.selectionStart
    const start = value.lastIndexOf('@', caret - 1)
    const before = `${value.slice(0, start)}@${person.name} `
    onChange(before + value.slice(caret))
    onPick(person)
    setQuery(null)
    input.current.focus()
    caretAfterPick.current = before.length
  }

  const onKeyDown = (e) => {
    if (!open) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((active + step + matches.length) % matches.length)
    } else if (e.key === 'Enter' || e.key === 'Tab') pick(matches[active])
    else if (e.key === 'Escape') setQuery(null)
    else return
    e.preventDefault()
  }

  return (
    <div className="mention-input">
      <input
        {...rest}
        ref={input}
        type="text"
        value={value}
        onChange={(e) => update(e.target.value, e.target.selectionStart)}
        onKeyDown={onKeyDown}
        onBlur={() => setQuery(null)}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        autoComplete="off"
      />
      {open && (
        <ul id={listId} role="listbox" aria-label="People to mention">
          {matches.map((person, i) => (
            <li
              key={person.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // Before the input loses focus, which would close the list.
              onPointerDown={(e) => {
                e.preventDefault()
                pick(person)
              }}
            >
              <Avatar person={person} size={24} />
              {person.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
